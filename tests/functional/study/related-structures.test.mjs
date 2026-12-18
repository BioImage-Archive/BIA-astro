import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { parse } from '@astrojs/compiler';
import { envField } from 'astro/config';
import { createComponentRenderer } from '../../support/astro/render-component.mjs';

let renderer;
let requests;
let responses;
const metadata = {
    emdb_id: 'EMD-11638',
    admin: { title: 'Cryo-EM structure of mouse heavy-chain apoferritin at 1.22 A' },
    crossreferences: { pdb_list: { pdb_reference: [{ pdb_id: '7a4m' }] } },
    structure_determination_list: { structure_determination: [{
        image_processing: [{ final_reconstruction: { resolution: { valueOf_: 1.22, units: 'Å' } } }],
    }] },
};

before(async () => {
    mock.method(globalThis, 'fetch', async (url) => {
        requests.push(String(url));
        const response = responses[String(url).split('/').pop()];
        if (response instanceof Error) throw response;
        return new Response(JSON.stringify(response ?? {}), { status: response ? 200 : 404 });
    });
    renderer = await createComponentRenderer({
        env: { schema: { PUBLIC_SEARCH_API: envField.string({ access: 'public', context: 'client', default: 'https://fixture.invalid' }) } },
    });
});

after(async () => {
    mock.restoreAll();
    await renderer?.close();
});

async function render(study, entries = {}, header = false) {
    requests = [];
    responses = entries;
    const original = structuredClone(study);
    const html = await renderer.render('tests/fixtures/related-structures.astro', { study, header });
    assert.deepEqual(study, original);
    return html;
}

test('maps show IDs, resolutions and associated models without descriptions or unrelated study PDB entries', async () => {
    const html = await render({
        emdb_accession: ['11638', '11638', '99999'],
        pdb_accession: ['7A4M', '1ABC'],
        see_also: [{ link_type: 'EMDB', link: 'https://www.ebi.ac.uk/emdb/EMD-11638' }],
    }, { 'EMD-11638': metadata, 'EMD-99999': { emdb_id: 'EMD-99999' } });
    assert.equal(requests.length, 2, 'duplicate links fetch each map only once');
    assert.match(html, /<table/);
    assert.match(html, /Map preview/);
    assert.match(html, /EMDB entry<\/th>/);
    assert.doesNotMatch(html, /Cryo-EM structure|description/);
    assert.match(html, /1.22 Å/);
    assert.match(html, /loading="lazy"/);
    const rows = html.match(/<tr[\s\S]*?<\/tr>/g);
    assert.equal(rows.length, 3);
    assert.match(rows[1], /PDB 7A4M/);
    assert.doesNotMatch(rows[1], /PDB 1ABC/);
    assert.match(rows[2], /None reported/);
    assert.match(html, /Other PDB entries linked to this study/);
    assert.match(html, /PDB 1ABC/);
    assert.equal((html.match(/PDB 7A4M/g) ?? []).length, 1);
});

test('one or many PDB references are supported and duplicate models are removed', async () => {
    for (const references of [{ pdb_id: '7a4m' }, [{ pdb_id: '7a4m' }, { pdb_id: '7A4M' }, { pdb_id: '1abc' }]]) {
        const html = await render({ emdb_accession: ['11638'] }, {
            'EMD-11638': { ...metadata, crossreferences: { pdb_list: { pdb_reference: references } } },
        });
        assert.equal((html.match(/PDB 7A4M/g) ?? []).length, 1);
        if (Array.isArray(references)) assert.match(html, /PDB 1ABC/);
    }
});

test('failed, missing and invalid API responses retain map links and do not imply no associated PDB', async () => {
    for (const response of [new Error('API unavailable'), undefined, { error: 'Entry unavailable' }]) {
        const html = await render({ emdb_accession: ['11638'], pdb_accession: ['7a4m'] }, { 'EMD-11638': response });
        assert.match(html, /href="https:\/\/www.ebi.ac.uk\/emdb\/EMD-11638"/);
        assert.match(html, /Association unavailable/);
        assert.match(html, /Not reported/);
        assert.match(html, /PDB 7A4M/);
        assert.doesNotMatch(html, /None reported/);
    }
});

test('PDB-only studies keep their links and studies without structures omit the section', async () => {
    const html = await render({ pdb_accession: ['7a4m', '7A4M'] });
    assert.match(html, /PDB entries linked to this study/);
    assert.doesNotMatch(html, /<table/);
    assert.equal((html.match(/PDB 7A4M/g) ?? []).length, 1);
    assert.equal(requests.length, 0);
    const empty = await render({});
    assert.doesNotMatch(empty, /<section|<table/);
});

test('API descriptions are omitted from the table', async () => {
    const html = await render({ emdb_accession: ['11638'] }, {
        'EMD-11638': { ...metadata, admin: { title: '<script>alert("unsafe")</script>' } },
    });
    assert.doesNotMatch(html, /script|unsafe/);
});

test('header retains the original PDB and EMDB ID lists and previews without duplicating metadata requests', async () => {
    const html = await render({
        accession_id: 'EMPIAR-XXXXX', title: 'Example study', author: [],
        emdb_accession: ['11638'], pdb_accession: ['7a4m', '1abc'],
    }, { 'EMD-11638': metadata }, true);
    assert.match(html, /Related PDB entries:/);
    assert.match(html, /Related EMDB entries:/);
    assert.match(html, />7a4m<\/a>/);
    assert.match(html, />1abc<\/a>/);
    assert.match(html, />EMD-11638<\/a> \(1.22 Å\)/);
    assert.match(html, /bia-related-entry-preview/);
    assert.doesNotMatch(html, /<table|related_structures/);
    assert.equal(requests.length, 1);
});

test('study page places the table inside Linked Information and retains its navigation when structures exist', async () => {
    const source = await readFile(new URL('../../../src/pages/study/[accessionID].astro', import.meta.url), 'utf8');
    const { ast } = await parse(source);
    const descendants = node => [node, ...(node.children ?? []).flatMap(descendants)];
    const linkedInformation = descendants(ast).find(node => node.name === 'section'
        && node.attributes?.some(attribute => attribute.name === 'id' && attribute.value === 'linked_information'));
    assert(linkedInformation);
    assert.equal(descendants(linkedInformation).filter(node => node.name === 'RelatedStructures').length, 1);
    assert.equal(descendants(ast).filter(node => node.name === 'RelatedStructures').length, 1);
    assert.match(source, /const hasLinkedInformation = otherLinkedInformation.length > 0 \|\| Boolean\(pdbLinks \|\| emdbLinks\)/);
    assert.match(source, /if \(!hasLinkedInformation\)/);
});
