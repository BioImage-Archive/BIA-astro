export const STUDY_RESULT_LIMIT = 10000;

export function isGroupedImageURL(url) {
    return url.pathname.endsWith('/images') && url.searchParams.get('group_by_study') !== 'false';
}

export function resetSearchPagination(url) {
    for (const key of ['pagination.page', 'cursor', 'page', 'prev_cursor_1', 'prev_cursor_2']) {
        url.searchParams.delete(key);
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
    url.searchParams.set('group_by_study', 'false');
    resetSearchPagination(url);
    return `${url.pathname}${url.search}`;
}
