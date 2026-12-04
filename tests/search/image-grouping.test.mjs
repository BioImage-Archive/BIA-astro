import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { clampGroupedPageSize, isGroupedImageURL, resetSearchPagination, studyImagesURL, restoreGroupingAfterScopeRemoval } from '../../src/components/search/image-grouping.mjs';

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
function navigationContext(query = '', mockNavigation = true) {
    class Element {}
    class HTMLFormElement extends Element {}
    const handlers = new Map(), windowHandlers = new Map(), navigations = [];
    const location = new URL('https://site.example/bioimage-archive/images' + query);
    const context = vm.createContext({
        URL, FormData, Element, HTMLFormElement, clampGroupedPageSize, isGroupedImageURL, resetSearchPagination,
        document: { addEventListener: (name, fn) => handlers.set(name, fn) },
        window: { location, addEventListener: (name, fn) => windowHandlers.set(name, fn) },
        history: { state: {} },
        capture: (url, options) => navigations.push({ url, options }),
    });
    vm.runInContext(source + (mockNavigation ? '\nnavigateSearch = capture;' : ''), context);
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
        const state = navigationContext('?query=cell&facet.organism=human&includeDerivedImages=false&sort_by=accession_id&sort_order=asc&pagination.page=8&cursor=old&prev_cursor_1=older&group_by=study&return_to_grouped=true');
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
        for (const key of ['pagination.page', 'cursor', 'prev_cursor_1', 'group_by', 'return_to_grouped']) assert.equal(url.searchParams.has(key), false);
    }
});

test('removing the final drill-down scope restores grouping without changing deliberate flat searches', () => {
    const original = new URL('https://site.example/bioimage-archive/images?query=cell&facet.organism=human');
    const scoped = new URL(studyImagesURL(original, 'S-BIAD693', 'dataset-a'), original);
    assert.equal(scoped.searchParams.get('return_to_grouped'), 'true');
    scoped.searchParams.delete('facet.accession_id');
    const datasetOnly = new URL(restoreGroupingAfterScopeRemoval(scoped.toString()), original);
    assert.equal(datasetOnly.searchParams.get('group_by_study'), 'false');
    scoped.searchParams.delete('facet.submission_dataset_uuid');
    const restored = new URL(restoreGroupingAfterScopeRemoval(scoped.toString()), original);
    assert.equal(restored.searchParams.get('group_by_study'), 'true');
    assert.equal(restored.searchParams.has('return_to_grouped'), false);
    assert.equal(restored.searchParams.get('query'), 'cell');
    assert.equal(restored.searchParams.get('facet.organism'), 'human');

    original.searchParams.set('group_by_study', 'false');
    const flat = new URL(studyImagesURL(original, 'S-BIAD693'), original);
    assert.equal(flat.searchParams.has('return_to_grouped'), false);
    flat.searchParams.delete('facet.accession_id');
    assert.equal(new URL(restoreGroupingAfterScopeRemoval(flat.toString()), original).searchParams.get('group_by_study'), 'false');
});

test('search shell replacement retains the selected view when grouping changes in either direction', async () => {
    for (const view of ['card-view', 'table-view', 'grid-view']) {
        for (const grouped of [true, false]) {
            const { context } = navigationContext('', false);
            const panels = Object.fromEntries(['card-view', 'table-view', 'grid-view'].map(id => [id, { style: {} }]));
            const radios = Object.fromEntries(Object.keys(panels).map(id => [id, { checked: id === 'card-view' }]));
            const currentShell = {
                classList: { add() {} }, setAttribute() {},
                querySelector: () => ({ value: view }),
                replaceWith() { context.document.getElementById = id => id === 'search-results-shell' ? nextShell : panels[id]; },
            };
            const nextShell = {
                classList: { remove() {} }, setAttribute() {},
                querySelector(selector) {
                    return radios[selector.match(/value="([^"]+)"/)[1]];
                },
            };
            context.document.getElementById = () => currentShell;
            context.fetch = async href => {
                assert.equal(new URL(href).searchParams.get('pagination.page_size'), grouped ? '50' : '90');
                return { ok: true, text: async () => '<html></html>' };
            };
            context.DOMParser = class { parseFromString() { return { title: 'Results', getElementById: () => nextShell }; } };
            context.history.pushState = () => {};
            vm.runInContext('initSearchResultsShell = () => {};', context);
            await vm.runInContext(`navigateSearch(new URL('https://site.example/bioimage-archive/images?group_by_study=${grouped}&pagination.page_size=90'))`, context);
            assert.equal(radios[view].checked, true);
            for (const [id, panel] of Object.entries(panels)) {
                assert.equal(panel.style.display, id === view ? 'block' : 'none');
            }
        }
    }
});

test('returning from drill-down caps inherited flat page sizes at the grouped API maximum', () => {
    const url = new URL(restoreGroupingAfterScopeRemoval('/bioimage-archive/images?return_to_grouped=true&group_by_study=false&pagination.page_size=90'), 'https://site.example');
    assert.equal(url.searchParams.get('group_by_study'), 'true');
    assert.equal(url.searchParams.get('pagination.page_size'), '50');
    for (const size of [1, 6, 30, 50]) {
        const valid = new URL(`https://site.example/bioimage-archive/images?pagination.page_size=${size}`);
        assert.equal(clampGroupedPageSize(valid).searchParams.get('pagination.page_size'), String(size));
    }
});

test('estimated result labels remain approximate after client initialization', () => {
    const { context } = navigationContext();
    context.HTMLElement = class {};
    context.shell = Object.assign(new context.HTMLElement(), {
        dataset: { totalResults: '2', pageSize: '2', resultsCount: '2', currentPage: '2', grouped: 'true', estimated: 'true' },
    });
    context.label = new context.HTMLElement();
    vm.runInContext('syncPaginatedResults({ querySelector: selector => selector === "#search-results-shell" ? shell : label })', context);
    assert.match(context.label.textContent, /3 - 4 of approximately 2 grouped results/);
    context.shell.dataset.estimated = 'false';
    vm.runInContext('syncPaginatedResults({ querySelector: selector => selector === "#search-results-shell" ? shell : label })', context);
    assert.doesNotMatch(context.label.textContent, /approximately/);
});
