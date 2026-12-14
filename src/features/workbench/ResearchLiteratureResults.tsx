import { useMemo } from 'react';
import type { AIRequest, SourceCandidate } from '../../domain/types';
import type { ResearchLiteratureSearch } from '../../domain/research-agent';
import { sourceCandidate } from '../../services/sources';
import { SourceRecommendations } from '../ai/SourceRecommendations';

function toCandidates(search: ResearchLiteratureSearch): SourceCandidate[] {
  return search.candidates.map((item) => ({
    ...sourceCandidate(item.doi ? `https://doi.org/${item.doi}` : item.url, item.title),
    kind: 'paper',
    authors: item.authors.join(', '),
    year: item.year ? String(item.year) : '',
    metadataSource: `https://api.openalex.org/works/${item.providerId}`,
    resolvedAt: item.retrievedAt,
    ...(item.abstract
      ? { abstract: { text: item.abstract, url: `https://openalex.org/${item.providerId}`, retrievedAt: item.retrievedAt } }
      : {}),
    ...(item.pdfUrl ? { pdfUrl: item.pdfUrl } : {}),
  }));
}

function dedupeKey(candidate: SourceCandidate): string[] {
  const keys: string[] = [];
  if (candidate.identifiers?.doi) keys.push(`doi:${candidate.identifiers.doi.toLowerCase()}`);
  if (candidate.identifiers?.arxiv) keys.push(`arxiv:${candidate.identifiers.arxiv.toLowerCase()}`);
  if (candidate.url) keys.push(`url:${candidate.url.toLowerCase()}`);
  const title = candidate.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
  if (title.length >= 6) keys.push(`title:${title}`);
  return keys;
}

export function ResearchLiteratureGroup({
  request,
  searches,
}: {
  request: AIRequest;
  searches: ResearchLiteratureSearch[];
}) {
  const { candidates, searching, errors, warnings, queries } = useMemo(() => {
    const seen = new Set<string>();
    const merged: SourceCandidate[] = [];
    const errorList: string[] = [];
    const warningList: string[] = [];
    const queryList: string[] = [];
    let isSearching = false;

    for (const search of searches) {
      if (search.query) queryList.push(search.query);
      if (search.status === 'searching') isSearching = true;
      if (search.error) errorList.push(search.error);
      if (search.warnings?.length) warningList.push(...search.warnings);
      for (const candidate of toCandidates(search)) {
        const keys = dedupeKey(candidate);
        if (keys.some((key) => seen.has(key))) continue;
        for (const key of keys) seen.add(key);
        merged.push(candidate);
      }
    }
    return {
      candidates: merged,
      searching: isSearching,
      errors: [...new Set(errorList)],
      warnings: [...new Set(warningList)],
      queries: [...new Set(queryList)],
    };
  }, [searches]);

  if (!searches.length) return null;

  return (
    <section
      className="research-agent-literature"
      aria-label={`文献检索：${queries.join(' / ')}`}
    >
      <small>
        OpenAlex 检索{queries.length > 1 ? `（${queries.length} 组关键词已合并去重）` : ` · ${queries[0] ?? ''}`}
      </small>
      {searching && <p role="status">正在检索文献…</p>}
      {errors.map((err, idx) => (
        <p role="alert" key={idx}>
          {err}
        </p>
      ))}
      {!searching && !errors.length && !candidates.length && (
        <p>未找到文献，可以在当前会话调整关键词继续。</p>
      )}
      {warnings.map((warning, index) => (
        <p className="research-agent-native-note" key={index}>
          {warning}
        </p>
      ))}
      <SourceRecommendations request={request} candidates={candidates} heading="检索到的文献" />
    </section>
  );
}

export function ResearchLiteratureResults({
  request,
  search,
}: {
  request: AIRequest;
  search: ResearchLiteratureSearch;
}) {
  return <ResearchLiteratureGroup request={request} searches={[search]} />;
}
