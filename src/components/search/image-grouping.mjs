export const STUDY_RESULT_LIMIT = 10000;
export const GROUPED_PAGE_SIZE_LIMIT = 50;

export function isGroupedImageURL(url) {
    return /\/images\/?$/.test(url.pathname)
        && url.searchParams.get('group_by_study') !== 'false';
}

export function resetSearchPagination(url) {
    for (const key of ['pagination.page', 'cursor', 'page', 'prev_cursor_1', 'prev_cursor_2']) {
        url.searchParams.delete(key);
    }
    return url;
}

export function clampGroupedPageSize(url) {
    if (isGroupedImageURL(url) && Number(url.searchParams.get('pagination.page_size')) > GROUPED_PAGE_SIZE_LIMIT) {
        url.searchParams.set('pagination.page_size', String(GROUPED_PAGE_SIZE_LIMIT));
    }
    return url;
}

// Keep drill-downs on the website and replace the study/dataset scope only.
export function studyImagesURL(currentURL, accession, datasetUUID = null) {
    const url = new URL(currentURL);
    for (const key of [...url.searchParams.keys()]) {
        if (['facet.accession_id', 'facet.submission_dataset_uuid'].includes(key.replace(/\.(eq|gt|gte|lt|lte)$/, ''))) {
            url.searchParams.delete(key);
        }
    }
    url.searchParams.set('facet.accession_id', accession);
    if (datasetUUID !== null) url.searchParams.set('facet.submission_dataset_uuid', datasetUUID);
    url.searchParams.delete('group_by');
    if (isGroupedImageURL(currentURL)) url.searchParams.set('return_to_grouped', 'true');
    url.searchParams.set('group_by_study', 'false');
    resetSearchPagination(url);
    return `${url.pathname}${url.search}`;
}

// Restore grouping only for drill-downs that started in grouped results.
export function restoreGroupingAfterScopeRemoval(href) {
    const url = new URL(href, 'http://local');
    const hasScope = ['facet.accession_id', 'facet.submission_dataset_uuid']
        .some(key => url.searchParams.has(key) || url.searchParams.has(`${key}.eq`));
    if (url.searchParams.get('return_to_grouped') === 'true' && !hasScope) {
        url.searchParams.set('group_by_study', 'true');
        url.searchParams.delete('return_to_grouped');
        resetSearchPagination(url);
        clampGroupedPageSize(url);
    }
    return `${url.pathname}${url.search}${url.hash}`;
}
