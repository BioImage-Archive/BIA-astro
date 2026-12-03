import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { isGroupedImageURL, resetSearchPagination, studyImagesURL } from '../../src/components/search/image-grouping.mjs';

test('study and dataset drill-downs preserve criteria and replace scope without API URLs', () => {
    const current = new URL('https://site.example/bioimage-archive/images?query=cell&facet.organism=mouse&facet.organism=rat&includeDerivedImages=false&size_x.gte=512&size_x.lte=2048&sort_by=accession_id&sort_order=asc&pagination.page=3&cursor=old&prev_cursor_1=older&group_by=study&facet.accession_id.eq=old&facet.submission_dataset_uuid.eq=old-dataset');
    for (const dataset of [null, 'dataset-uuid']) {
        const url = new URL(studyImagesURL(current, 'S-BIAD693', dataset), current);
        assert.equal(url.origin, current.origin);
        assert.equal(url.pathname, current.pathname);
        assert.equal(url.searchParams.get('facet.accession_id'), 'S-BIAD693');
        assert.equal(url.searchParams.get('facet.submission_dataset_uuid'), dataset);
        assert.equal(url.searchParams.get('query'), 'cell');
        assert.deepEqual(url.searchParams.getAll('facet.organism'), ['mouse', 'rat']);
        assert.equal(url.searchParams.get('size_x.gte'), '512');
        assert.equal(url.searchParams.get('size_x.lte'), '2048');
        assert.equal(url.searchParams.get('sort_by'), 'accession_id');
        assert.equal(url.searchParams.get('sort_order'), 'asc');
        assert.equal(url.searchParams.get('includeDerivedImages'), 'false');
        assert.equal(url.searchParams.get('group_by_study'), 'false');
        for (const key of ['pagination.page', 'cursor', 'prev_cursor_1', 'group_by', 'facet.accession_id.eq', 'facet.submission_dataset_uuid.eq']) assert.equal(url.searchParams.has(key), false);
    }
    assert.equal(current.searchParams.get('cursor'), 'old');
});

// Exercise the existing navigation callbacks without a browser or a network.
const source = (await readFile(new URL('../../src/components/search/search-results.js', import.meta.url), 'utf8'))
    .replace(/^import .*;\n/, '').replace(/initSearchResultsShell\(document\);\s*$/, '');
function navigationContext(query = '') {
    class Element {}
    class HTMLFormElement extends Element {}
    const handlers = new Map(), windowHandlers = new Map(), navigations = [];
    const location = new URL('https://site.example/bioimage-archive/images' + query);
    const context = vm.createContext({
        URL, FormData, Element, HTMLFormElement, isGroupedImageURL, resetSearchPagination,
        document: { addEventListener: (name, fn) => handlers.set(name, fn) },
        window: { location, addEventListener: (name, fn) => windowHandlers.set(name, fn) },
        history: { state: {} },
        capture: (url, options) => navigations.push({ url, options }),
    });
    vm.runInContext(source + '\nnavigateSearch = capture;', context);
    return { context, handlers, windowHandlers, navigations, location, HTMLFormElement };
}

test('grouped page URLs survive reload/history while flat image cursor history stays unchanged', () => {
    const { context } = navigationContext();
    const clean = value => vm.runInContext(`buildCleanHistoryURL(new URL(${JSON.stringify(value)})).toString()`, context);
    const grouped = new URL(clean('https://site.example/bioimage-archive/images?pagination.page=4&cursor=ignore'));
    assert.equal(grouped.searchParams.get('pagination.page'), '4');
    assert.equal(grouped.searchParams.has('cursor'), false);
    const flat = new URL(clean('https://site.example/bioimage-archive/images?group_by_study=false&pagination.page=4&cursor=image'));
    assert.equal(flat.searchParams.get('group_by_study'), 'false');
    assert.equal(flat.searchParams.has('pagination.page'), false);
    assert.equal(flat.searchParams.has('cursor'), false);
});

test('text search preserves image criteria and mode; back/forward uses the stored URL', () => {
    const state = navigationContext('?group_by_study=false&includeDerivedImages=true&facet.organism=human&pagination.page=8&cursor=old');
    state.context.FormData = class { get() { return 'new query'; } };
    const target = Object.assign(new state.HTMLFormElement(), { id: 'searchForm', action: 'https://site.example/bioimage-archive/images' });
    state.handlers.get('submit')({ target, preventDefault() {} });
    assert.equal(state.navigations[0].url.searchParams.get('query'), 'new query');
    assert.equal(state.navigations[0].url.searchParams.get('group_by_study'), 'false');
    assert.equal(state.navigations[0].url.searchParams.get('includeDerivedImages'), 'true');
    assert.equal(state.navigations[0].url.searchParams.get('facet.organism'), 'human');
    assert.equal(state.navigations[0].url.searchParams.has('cursor'), false);
    state.windowHandlers.get('popstate')({ state: { page: 8 } });
    assert.equal(state.navigations[1].url.toString(), state.location.toString());
    assert.equal(state.navigations[1].options.push, false);
});

test('grouping switch preserves search criteria and resets pagination in both directions', () => {
    for (const checked of [true, false]) {
        const state = navigationContext('?query=cell&facet.organism=human&includeDerivedImages=false&sort_by=accession_id&sort_order=asc&pagination.page=8&cursor=old&prev_cursor_1=older&group_by=study');
        let change;
        state.context.root = { querySelector(selector) {
            assert.equal(selector, '#groupedImagesToggle');
            return { addEventListener(event, handler) { assert.equal(event, 'change'); change = handler; } };
        } };
        vm.runInContext('initGroupingToggle(root)', state.context);
        change({ target: { checked } });
        const url = state.navigations[0].url;
        assert.equal(url.searchParams.get('group_by_study'), String(checked));
        for (const [key, value] of [['query', 'cell'], ['facet.organism', 'human'], ['includeDerivedImages', 'false'], ['sort_by', 'accession_id'], ['sort_order', 'asc']]) {
            assert.equal(url.searchParams.get(key), value);
        }
        for (const key of ['pagination.page', 'cursor', 'prev_cursor_1', 'group_by']) assert.equal(url.searchParams.has(key), false);
    }
});
