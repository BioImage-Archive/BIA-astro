import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const output = path.join(repository, 'artifacts/search-rendering');
let root;
let server;
const pages = {};
const awaitFixture = await readFile(new URL('../fixtures/api/browse-image-grouped-response.json', import.meta.url), 'utf8');
const cases = {
    grouped_default: "",
    grouped_boundaries: "",
    dataset_off: "group_by_study=false&facet.accession_id=S-BIAD693&facet.submission_dataset_uuid=50235a02-f983-4af8-ab4a-7a9f4136258a&includeDerivedImages=true&size_x.gte=512",
    grouped_limit: "pagination.page=99999&pagination.page_size=30&cursor=image-cursor&group_by=dataset",
    grouped_underestimate: "pagination.page=2&pagination.page_size=2",
    grouped_underestimate_limit: "pagination.page=5000&pagination.page_size=2",
    grouped_empty: "",
    grouped_error: "",
    image_cursor: "group_by_study=false&cursor=image-cursor&pagination.page=10001",

    grouped_off: "group_by_study=false&facet.accession_id=S-BIAD634",
    grouped_more: "facet.organism=homo+sapiens&pagination.page_size=10&has_converted_image=true&includeDerivedImages=false&sort_by=accession_id&sort_order=asc",

    canonical: "size_t=1",
    legacy: "size_t=+1&facet.image_format=czi",
    alias: "size_t.eq=+1",
    repeated: "size_t=1&size_t=2-10&facet.image_format=czi&pagination.page_size=25&sort_by=accession_id&sort_order=asc",
    missing: "size_t=2-10",
    omitted: "size_t=2-10",
    empty: "size_t=0",
    range: "size_t=2-10&total_physical_size_x=%E2%89%A40.000000001000000",
    study: "facet.year=2025",
    unavailable: "size_t=1",
    blank: "size_t=&size_t.eq=1",
    missing_channels: "size_c=1",
    omitted_channels: "size_c=1",
    missing_year: "facet.year=2025",
    omitted_year: "facet.year=2025",
    foreign_study: "size_t=1",
    foreign_image: "facet.year=2025",
    scientific_bounds: "total_physical_size_x=%3E1e-9&total_physical_size_y=%E2%89%A42e-9&voxel_physical_size_x=1e-9-2e-9",
    malformed_range: "size_t=1-2-3",
    scientific: "total_physical_size_x=1e-9&total_physical_size_y=2.50e-12&voxel_physical_size_x=1e-9",

};
const requests = [];
let imageFixture;

after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (root) await rm(root, { recursive: true, force: true });
});

before(async () => {
    const fixture = JSON.parse(await readFile(path.join(repository, 'tests/fixtures/api/browse-image-response.json')));
    imageFixture = fixture;
    const groupedFixture = JSON.parse(await readFile(path.join(repository, "tests/fixtures/api/browse-image-grouped-response.json")));
    const studyFixture = JSON.parse(await readFile(path.join(repository, 'tests/fixtures/api/browse-study-response.json')));
    server = createServer((request, response) => {
        const url = new URL(request.url, 'http://local');
        requests.push(url);
        if (url.searchParams.get('query') === 'unavailable' || url.searchParams.get('query') === 'grouped_error') {
            response.writeHead(503);
            response.end();
            return;
        }
        const grouped = url.pathname.endsWith('/grouped');
        const sampleGrouping = grouped && url.searchParams.get('query')?.startsWith('grouped_');
        const data = structuredClone(sampleGrouping ? groupedFixture : url.pathname.endsWith('/study') ? studyFixture : fixture);
        if (['grouped_more', 'grouped_limit'].includes(url.searchParams.get('query'))) {
            data.hits[0].matching_images = 20;
            data.hits[0].matching_images_relation = 'gte';
            data.pagination.total_studies = 12000;
            data.pagination.total_pages = 1200;
            data.pagination.page_size = Number(url.searchParams.get('pagination.page_size'));
            data.pagination.page = Number(url.searchParams.get('pagination.page'));
            data.pagination.next_cursor = 'must-not-use-image-cursor';
        }
        if (url.searchParams.get('query')?.startsWith('grouped_underestimate')) {
            data.hits = data.hits.slice(0, 2);
            data.pagination.page_size = 2;
            data.pagination.page = Number(url.searchParams.get('pagination.page'));
            data.pagination.total_studies = 2;
            data.pagination.total_pages = 1;
        }
        // Synthetic boundaries: repeated dataset titles must keep UUID identity;
        // exact counts suppress links, gte forces links, and null has no dataset link.
        if (url.searchParams.get('query') === 'grouped_boundaries') {
            data.hits = data.hits.slice(0, 2);
            const first = data.hits[0];
            const image = first.datasets[0].images[0];
            first.datasets = [
                { submission_dataset_uuid: 'dataset-a', dataset_title: 'Same title', matching_images: 1, matching_images_relation: 'eq', images: [image] },
                { submission_dataset_uuid: 'dataset-b', dataset_title: 'Same title', matching_images: 1, matching_images_relation: 'gte', images: [image] },
            ];
            first.matching_images = 2;
            first.matching_images_relation = 'eq';
            const second = data.hits[1];
            second.datasets = [{ submission_dataset_uuid: null, dataset_title: null, matching_images: 1, matching_images_relation: 'gte', images: [image] }];
            second.matching_images = 1;
            second.matching_images_relation = 'gte';
        }
        // Synthetic omissions/empty results exercise API boundaries absent from
        // the complete captures. The stub does not emulate backend filtering.
        if (url.searchParams.get('query') === 'missing') data.facets.time_steps.buckets = [];
        if (url.searchParams.get('query') === 'omitted') delete data.facets.time_steps;
        if (url.searchParams.get('query') === 'missing_channels') data.facets.number_of_channels.buckets = [];
        if (url.searchParams.get('query') === 'omitted_channels') delete data.facets.number_of_channels;
        if (url.searchParams.get('query') === 'missing_year') data.facets.release_date.buckets = [];
        if (url.searchParams.get('query') === 'omitted_year') delete data.facets.release_date;
        if (url.searchParams.get('query') === 'empty') {
            data.hits.hits = [];
            data.hits.total.value = 0;
            data.facets = {};
        }
        if (grouped && !sampleGrouping) {
            data.hits = [];
            data.pagination.total_studies = 0;
        }
        if (url.searchParams.get('query') === 'grouped_empty') {
            data.hits = [];
            data.pagination.total_studies = 0;
        }
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(data));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    await mkdir(output, { recursive: true });
    root = await mkdtemp(path.join(output, 'application-'));
    await cp(path.join(repository, 'src'), path.join(root, 'src'), {
        recursive: true, filter: source => !['pages', 'content'].includes(path.relative(path.join(repository, 'src'), source).split(path.sep)[0]),
    });
    await mkdir(path.join(root, 'src/pages'), { recursive: true });
    await symlink(path.join(repository, 'node_modules'), path.join(root, 'node_modules'), 'dir');
    await writeFile(path.join(root, 'package.json'), '{"type":"module"}\n');
    await writeFile(path.join(root, 'astro.config.mjs'), `
import { defineConfig, envField } from 'astro/config';
export default defineConfig({
    cacheDir: ${JSON.stringify(path.join(root, '.astro-cache'))},
    vite: { cacheDir: ${JSON.stringify(path.join(root, '.vite'))} },
    env: { schema: { PUBLIC_SEARCH_API: envField.string({ access: 'public', context: 'client', default: 'http://127.0.0.1:${server.address().port}' }) } }
});
`);
    for (const [name, params] of Object.entries(cases)) {
        await writeFile(path.join(root, `src/pages/${name}.astro`), `---
import Search from '../components/search/Search.astro';
const url = new URL(${JSON.stringify('http://local/bioimage-archive/' + (['study', 'missing_year', 'omitted_year', 'foreign_study'].includes(name) ? 'studies' : 'images') + '?' + params + '&query=' + name)});
---
<Search url={url} query=${JSON.stringify(name)} searchType=${JSON.stringify(['study', 'missing_year', 'omitted_year', 'foreign_study'].includes(name) ? 'study' : 'image')} />
`);
    }
    await promisify(execFile)(process.execPath, [path.join(repository, 'node_modules/astro/astro.js'), 'build', '--root', root],
        {
            cwd: repository,
            // A developer's API override must not redirect fixture tests to a
            // live service. The child build owns this server-reachable endpoint.
            env: { ...process.env, PUBLIC_SEARCH_API: `http://127.0.0.1:${server.address().port}` },
            timeout: 120000,
            maxBuffer: 2 * 1024 * 1024,
        });
    for (const name of Object.keys(cases)) pages[name] = await readFile(path.join(root, `dist/${name}/index.html`), 'utf8');
});

function inputs(html, name) {
    return [...html.matchAll(/<input\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)].map(match => match[0]).filter(tag => tag.includes(`name="${name}"`));
}
function checked(html, name, value) {
    const input = inputs(html, name).find(tag => tag.includes(`value="${value}"`));
    assert.ok(input, `Missing ${name}=${value}`);
    assert.match(input, /\schecked(?:\s|>|=)/);
    return input;
}
function request(name) { return requests.find(url => url.searchParams.get('query') === name); }
function chipURL(html, label) {
    const tag = [...html.matchAll(/<a\b[^>]*>/g)].map(match => match[0]).find(tag => tag.includes(`aria-label="${label}"`));
    assert.ok(tag, `Missing chip: ${label}`);
    return new URL(tag.match(/href="([^"]+)"/)[1].replaceAll('&amp;', '&').replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))), 'http://local');
}

for (const name of ['canonical', 'legacy', 'alias']) {
    test(`${name} numeric deep link renders a checked successful control`, () => {
        checked(pages[name], 'size_t', '1');
        assert.equal(request(name).searchParams.get('size_t.eq'), '1');
        assert.match(pages[name], /aria-label="Remove Time Steps: 1"/);
        assert.ok(inputs(pages[name], 'size_t').every(tag => !tag.includes('value=" ')));
    });
}

test('text-chip removal retains repeated numeric values and navigation preferences', () => {
    checked(pages.repeated, 'size_t', '1');
    checked(pages.repeated, 'size_t', '2-10');
    const url = chipURL(pages.repeated, 'Remove Image Format: czi');
    assert.deepEqual(url.searchParams.getAll('size_t'), ['1', '2-10']);
    assert.equal(url.searchParams.has('facet.image_format'), false);
    assert.equal(url.searchParams.get('pagination.page_size'), '25');
    assert.equal(url.searchParams.get('sort_by'), 'accession_id');
    assert.equal(url.searchParams.get('sort_order'), 'asc');
    const numericRemoved = chipURL(pages.repeated, 'Remove Time Steps: 1');
    assert.deepEqual(numericRemoved.searchParams.getAll('size_t'), ['2-10']);
    assert.equal(numericRemoved.searchParams.get('facet.image_format'), 'czi');
});

for (const name of ['missing', 'omitted', 'empty']) {
    test(`${name} response retains the active numeric control and removal chip`, () => {
        const value = name === 'empty' ? '0' : '2-10';
        checked(pages[name], 'size_t', value);
        assert.match(pages[name], new RegExp(`aria-label="Remove Time Steps: ${value}"`));
        assert.equal(chipURL(pages[name], `Remove Time Steps: ${value}`).searchParams.has('size_t'), false);
        const section = pages[name].split('id="facet-section-size_t"')[1].split('<form')[0];
        const row = section.split('class="facet-label-inner"')[1].split('</label>')[0];
        assert.doesNotMatch(row, /class="facet-count"/);
        if (name === 'empty') assert.match(pages[name], /data-total-results="0"/);
    });
}

test('range/comparison tokens reach the existing API serializer without precision loss', () => {
    checked(pages.range, 'size_t', '2-10');
    checked(pages.range, 'total_physical_size_x', '≤0.000000001000000');
    const params = request('range').searchParams;
    assert.equal(params.get('size_t.gte'), '2');
    assert.equal(params.get('size_t.lte'), '10');
    assert.equal(params.get('total_physical_size_x.lte'), '0.000000001000000');
});

test('scientific-notation selections retain readable labels and exact submitted values', () => {
    for (const [field, value, title] of [
        ['total_physical_size_x', '1e-9', 'Total Physical Size X (m)'],
        ['total_physical_size_y', '2.50e-12', 'Total Physical Size Y (m)'],
        ['voxel_physical_size_x', '1e-9', 'Voxel Physical Size X (m/px)'],
    ]) {
        const input = checked(pages.scientific, field, value);
        const id = input.match(/\sid="([^"]+)"/)[1];
        const label = pages.scientific.match(new RegExp(`<label\\b[^>]*for="${id}"[^>]*>([\\s\\S]*?)<\\/label>`))[1];
        assert.equal(label.replace(/<[^>]*>/g, '').trim(), value);
        const chip = pages.scientific.match(new RegExp(`<a\\b[^>]*aria-label="Remove ${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: ${value}"[^>]*>([\\s\\S]*?)<\\/a>`))[1];
        assert.equal(chip.match(/<span\b[^>]*class="facet-value"[^>]*>([\s\S]*?)<\/span>/)[1], value);
        assert.equal(request('scientific').searchParams.get(`${field}.eq`), value);
    }
});

test('study facets retain numeric year checkedness and the study endpoint', () => {
    checked(pages.study, 'facet.year', '2025');
    assert.equal(request('study').pathname, '/website/browse/study');
    assert.equal(request('study').searchParams.get('facet.year.eq'), '2025');
});

test('an API failure does not fabricate a successful selected-only aggregation', () => {
    assert.equal(inputs(pages.unavailable, 'size_t').filter(tag => !tag.includes('type="hidden"')).length, 0);
    assert.doesNotMatch(pages.unavailable, /aria-label="Remove Time Steps: 1"/);
});

test('all numeric facets render the original API order with label/control wiring', () => {
    const fields = {
        image_pixel_x: 'size_x', image_pixel_y: 'size_y', image_pixel_z: 'size_z', time_steps: 'size_t',
        total_size_in_bytes: 'total_size_in_bytes',
        total_physical_size_x: 'total_physical_size_x', total_physical_size_y: 'total_physical_size_y', total_physical_size_z: 'total_physical_size_z',
        voxel_physical_size_x: 'voxel_physical_size_x', voxel_physical_size_y: 'voxel_physical_size_y', voxel_physical_size_z: 'voxel_physical_size_z',
    };
    for (const [facetKey, queryKey] of Object.entries(fields)) {
        const controls = inputs(pages.canonical, queryKey);
        const values = controls.map(tag => tag.match(/value="([^"]*)"/)[1]
            .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replaceAll('&gt;', '>').replaceAll('&lt;', '<'));
        assert.deepEqual(values, imageFixture.facets[facetKey].buckets.map(bucket => String(bucket.key)));
        for (const tag of controls) {
            const id = tag.match(/\sid="([^"]+)"/)[1];
            assert.ok(pages.canonical.includes(`for="${id}"`));
        }
    }
});

test('an empty numeric value creates no selected option or active chip', () => {
    assert.ok(inputs(pages.blank, 'size_t').every(tag => !/\schecked(?:\s|>|=)/.test(tag)));
    assert.doesNotMatch(pages.blank, /aria-label="Remove Time Steps:/);
    assert.equal(request('blank').searchParams.has('size_t.eq'), false);
});

for (const [name, queryKey, value, title] of [
    ['missing_channels', 'size_c', '1', 'Channels'],
    ['omitted_channels', 'size_c', '1', 'Channels'],
    ['missing_year', 'facet.year', '2025', 'Release Year'],
    ['omitted_year', 'facet.year', '2025', 'Release Year'],
]) {
    test(`${name} retains the selected numeric control and chip`, () => {
        checked(pages[name], queryKey, value);
        assert.equal(chipURL(pages[name], `Remove ${title}: ${value}`).searchParams.has(queryKey), false);
    });
}

test('omitted-group retention does not add image controls to study browse or vice versa', () => {
    assert.equal(inputs(pages.foreign_study, 'size_t').filter(tag => !tag.includes('type="hidden"')).length, 0);
    assert.equal(inputs(pages.foreign_image, 'facet.year').filter(tag => !tag.includes('type="hidden"')).length, 0);
});


test('scientific comparisons and range bounds preserve API operators and source precision', () => {
    for (const [field, value] of [
        ['total_physical_size_x', '>1e-9'], ['total_physical_size_y', '≤2e-9'],
        ['voxel_physical_size_x', '1e-9-2e-9'],
    ]) checked(pages.scientific_bounds, field, value);
    const params = request('scientific_bounds').searchParams;
    assert.equal(params.get('total_physical_size_x.gt'), '1e-9');
    assert.equal(params.get('total_physical_size_y.lte'), '2e-9');
    assert.equal(params.get('voxel_physical_size_x.gte'), '1e-9');
    assert.equal(params.get('voxel_physical_size_x.lte'), '2e-9');
    for (const field of ['total_physical_size_x', 'total_physical_size_y', 'voxel_physical_size_x']) {
        assert.equal(params.has(`${field}.eq`), false);
    }
    const input = checked(pages.scientific_bounds, 'voxel_physical_size_x', '1e-9-2e-9');
    const id = input.match(/\sid="([^"]+)"/)[1];
    const label = pages.scientific_bounds.match(new RegExp(`<label\\b[^>]*for="${id}"[^>]*>([\\s\\S]*?)<\\/label>`))[1];
    assert.match(label, /1 nm - 2 nm/);
    assert.doesNotMatch(label, /undefined|NaN/);
});

test('malformed numeric ranges remain whole instead of discarding extra bounds', () => {
    checked(pages.malformed_range, 'size_t', '1-2-3');
    const params = request('malformed_range').searchParams;
    assert.equal(params.get('size_t.eq'), '1-2-3');
    assert.equal(params.has('size_t.gte'), false);
    assert.equal(params.has('size_t.lte'), false);
    assert.match(pages.malformed_range, />1-2-3</);
});

test('images default to study sections with study counts and existing image links', () => {
    const html = pages.grouped_default;
    assert.equal(request('grouped_default').pathname, '/website/browse/image/grouped');
    assert.equal(request('grouped_default').searchParams.has('group_by'), false);
    assert.equal(request('grouped_default').searchParams.get('pagination.page_size'), '6');
    assert.doesNotMatch(html, /imageGrouping|groupByStudyToggle|Coming soon/);
    assert.match(html, /id="groupedImagesToggle"[^>]*checked/);
    assert.match(html, /for="groupedImagesToggle"/);
    assert.match(html, /The phenotypic landscape of essential human genes/);
    assert.match(html, /Secondary live-cell pooled imaging CRISPR screen/);
    assert.match(html, /data-dataset-uuid="50235a02-f983-4af8-ab4a-7a9f4136258a"/);
    assert.match(html, /1 - 10 of (approximately )?306 (studies|grouped results)/);
    assert.match(html, /Images from S-BIAD693/);
    assert.match(html, /(?:Studies per page|Page size):/);
    const sample = JSON.parse(awaitFixture);
    const cards = html.split('id="card-view"')[1].split('id="table-view"')[0];
    for (const study of sample.hits) for (const dataset of study.datasets) for (const image of dataset.images) {
        assert.ok(cards.includes(`data-message="${image.uuid}"`), `Missing image ${image.uuid}`);
    }
    assert.match(cards, /loading="lazy"/);
    assert.equal(requests.filter(url => url.searchParams.get('query') === 'grouped_default').length, 1);
});

test('disabling grouping uses flat image results and preserves study selection', () => {
    const url = request('grouped_off');
    assert.equal(url.pathname, '/website/browse/image');
    assert.equal(url.searchParams.get('facet.accession_id'), 'S-BIAD634');
    assert.doesNotMatch(pages.grouped_off, /imageGrouping/);
    assert.match(pages.grouped_off, /id="groupedImagesToggle"/);
    assert.doesNotMatch(pages.grouped_off, /id="groupedImagesToggle"[^>]*checked/);
    assert.match(pages.grouped_off, /name="group_by_study" value="false"/);
    assert.match(pages.grouped_off, /name="facet.accession_id" value="S-BIAD634"/);
    assert.equal(chipURL(pages.grouped_off, 'Remove Query: grouped_off').searchParams.get('group_by_study'), 'false');
});

test('study drill-down preserves filters and query and disables grouping', () => {
    const html = pages.grouped_more;
    assert.match(html, /At least 20 matching images/);
    assert.equal(request('grouped_more').searchParams.get('has.converted_image'), 'true');
    assert.equal(request('grouped_more').searchParams.has('has.thumbnail'), false);
    const href = html.match(/href="([^"]+)"[^>]*>View all matching images/)[1];
    const url = new URL(href.replaceAll('&amp;', '&').replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))), 'http://local');
    assert.equal(url.pathname, '/bioimage-archive/images');
    assert.equal(url.searchParams.get('group_by_study'), 'false');
    assert.equal(url.searchParams.get('facet.accession_id'), 'S-BIAD693');
    assert.equal(url.searchParams.get('facet.organism'), 'homo sapiens');
    assert.equal(url.searchParams.get('query'), 'grouped_more');
    assert.equal(url.searchParams.has('pagination.page'), false);
    assert.match(html, /data-capped-page="1000"/);
    assert.equal(url.searchParams.get('includeDerivedImages'), 'false');
    assert.equal(url.searchParams.has('facet.submission_dataset_uuid'), false);
    assert.equal(url.searchParams.has('cursor'), false);
    assert.equal(request('grouped_more').searchParams.get('includeDerivedImages'), 'false');
    assert.equal(request('grouped_more').searchParams.get('sort_by'), 'accession_id');
    assert.equal(request('grouped_more').searchParams.get('sort_order'), 'asc');
    assert.equal(chipURL(html, 'Remove Organism: homo sapiens').searchParams.get('includeDerivedImages'), 'false');
});

test('grouped pagination caps study offsets and ignores cursors and dataset URLs', () => {
    const url = request('grouped_limit');
    assert.equal(url.searchParams.has('group_by'), false);
    assert.equal(url.searchParams.has('cursor'), false);
    assert.equal(url.searchParams.get('pagination.page'), '333');
    assert.match(pages.grouped_limit, /data-capped-page="333"/);
    assert.match(pages.grouped_limit, /data-estimated="true"/);
    assert.doesNotMatch(pages.grouped_limit, /must-not-use-image-cursor/);
    assert.match(pages.grouped_limit, /href="[^"]*pagination.page=332/);
    assert.match(pages.grouped_limit, /data-has-cursor="false"/);
});

test('flat image requests keep cursor pagination', () => {
    const url = request('image_cursor');
    assert.equal(url.pathname, '/website/browse/image');
    assert.equal(url.searchParams.get('cursor'), 'image-cursor');
    assert.equal(url.searchParams.has('pagination.page'), false);
    assert.equal(url.searchParams.has('group_by'), false);
    assert.match(pages.image_cursor, /data-has-cursor="true"/);
});

test('empty and failed grouped requests have distinct messages', () => {
    assert.match(pages.grouped_empty, /No results found/);
    assert.doesNotMatch(pages.grouped_empty, /role="alert"/);
    assert.match(pages.grouped_error, /role="alert"[^>]*>Unable to load results/);
    assert.doesNotMatch(pages.grouped_error, /No results found/);
});

test('estimated study totals do not stop navigation after a full page', () => {
    const html = pages.grouped_underestimate;
    assert.match(html, /data-total-pages="3"/);
    assert.match(html, /data-next-href="[^"]*pagination.page=3/);
    assert.match(html, /3 - 4 of (approximately )?2 (studies|grouped results)/);
    assert.match(pages.grouped_underestimate_limit, /data-capped-page="5000"/);
    const nav = pages.grouped_underestimate_limit.match(/<nav[^>]*class="vf-pagination"[\s\S]*?<\/nav>/)?.[0] ?? '';
    assert.doesNotMatch(nav, /pagination.page=5001/);
    assert.match(nav, /<span[^>]*>Next<\/span>/);
});

function drillDownLinks(html) {
    const cards = html.split('id="card-view"')[1].split('id="table-view"')[0];
    return [...cards.matchAll(/<a[^>]*class="[^"]*study-images-link[^"]*"[^>]*href="([^"]+)"/g)]
        .map(match => new URL(match[1].replaceAll('&amp;', '&').replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))), 'http://local'));
}

test('dataset links add the UUID while study links preserve the broader study scope', () => {
    const links = drillDownLinks(pages.grouped_more);
    const study = links.find(url => url.searchParams.get('facet.accession_id') === 'S-BIAD693' && !url.searchParams.has('facet.submission_dataset_uuid'));
    const dataset = links.find(url => url.searchParams.get('facet.submission_dataset_uuid') === '50235a02-f983-4af8-ab4a-7a9f4136258a');
    assert.ok(study);
    assert.ok(dataset);
    for (const url of [study, dataset]) {
        assert.equal(url.pathname, '/bioimage-archive/images');
        assert.equal(url.searchParams.get('group_by_study'), 'false');
        assert.equal(url.searchParams.get('includeDerivedImages'), 'false');
        assert.equal(url.searchParams.get('facet.organism'), 'homo sapiens');
        assert.equal(url.searchParams.get('sort_by'), 'accession_id');
        assert.equal(url.searchParams.get('sort_order'), 'asc');
        assert.equal(url.searchParams.has('pagination.page'), false);
        assert.equal(url.searchParams.has('cursor'), false);
    }
});

test('repeated dataset titles keep identity, exact previews suppress links, and gte forces links', () => {
    const html = pages.grouped_boundaries;
    assert.match(html, /data-dataset-uuid="dataset-a"/);
    assert.match(html, /data-dataset-uuid="dataset-b"/);
    assert.match(html, /data-dataset-uuid="unassigned"/);
    assert.match(html, /Unassigned dataset/);
    const links = drillDownLinks(html);
    assert.equal(links.length, 2);
    assert.equal(links[0].searchParams.get('facet.submission_dataset_uuid'), 'dataset-b');
    assert.equal(links[1].searchParams.get('facet.accession_id'), 'S-BIAD1201');
    assert.equal(links[1].searchParams.has('facet.submission_dataset_uuid'), false);
    assert.equal(links.some(url => url.searchParams.get('facet.submission_dataset_uuid') === 'null'), false);
});

test('flat dataset drill-down submits both filters and keeps them through facet navigation', () => {
    const url = request('dataset_off');
    assert.equal(url.pathname, '/website/browse/image');
    assert.equal(url.searchParams.get('facet.accession_id'), 'S-BIAD693');
    assert.equal(url.searchParams.get('facet.submission_dataset_uuid'), '50235a02-f983-4af8-ab4a-7a9f4136258a');
    assert.equal(url.searchParams.get('includeDerivedImages'), 'true');
    assert.equal(url.searchParams.get('size_x.gte'), '512');
    const chip = chipURL(pages.dataset_off, 'Remove Query: dataset_off');
    assert.equal(chip.searchParams.get('group_by_study'), 'false');
    assert.equal(chip.searchParams.get('facet.submission_dataset_uuid'), '50235a02-f983-4af8-ab4a-7a9f4136258a');
    assert.equal(chip.searchParams.get('size_x.gte'), '512');
});
