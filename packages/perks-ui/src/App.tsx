// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 lifan-builds and contributors. Perks Reminder; Section 7 attribution terms in ATTRIBUTION.md.
import { useCallback, useEffect, useState } from 'react';
import { describeError, listImported, searchCards, type ImportResult, type ImportedCardSummary, type SearchResult } from './api';
import { Footer } from './components/Footer';
import { ImportedList } from './components/ImportedList';
import { PreviewDialog } from './components/PreviewDialog';
import { ResultCard } from './components/ResultCard';
import { SearchBox, type CountryFilter } from './components/SearchBox';

export default function App() {
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [lastQuery, setLastQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [imported, setImported] = useState<ImportedCardSummary[]>([]);

  const refreshImported = useCallback(async () => {
    try {
      setImported((await listImported()).cards);
    } catch (e) {
      setError(describeError(e));
    }
  }, []);

  useEffect(() => {
    void refreshImported();
  }, [refreshImported]);

  const onSearch = async (query: string, country: CountryFilter) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await searchCards(query, country || undefined);
      setResults(response.results);
      setLastQuery(query);
    } catch (e) {
      setResults(null);
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const onImported = async (result: ImportResult) => {
    setPreviewId(null);
    setNotice(
      `${result.change === 'unchanged' ? 'Already up to date' : result.change === 'updated' ? 'Updated' : 'Imported'}: ${result.card.name}.${result.auditId ? ` Undo with "perks-reminder undo ${result.auditId}" (audit ${result.auditId}).` : ''}`
    );
    setResults((current) => current?.map((r) => (r.id === result.card.id.replace('card:oc:', '') ? { ...r, alreadyImported: true } : r)) ?? null);
    await refreshImported();
  };

  const closePreview = useCallback(() => setPreviewId(null), []);

  return (
    <div className="page">
      <header className="masthead">
        <h1>Perks Reminder</h1>
        <p className="muted">Find a card that is not in the catalog and import it from OpenCard DB.</p>
      </header>

      <main>
        <SearchBox busy={busy} onSearch={onSearch} />
        {error && (
          <p role="alert" className="alert">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="notice">
            {notice}
          </p>
        )}

        {results && results.length === 0 && <p className="hint">No matching US or Canadian cards found. Try the issuer name or part of the card name.</p>}
        {results && results.length > 0 && (
          <section aria-label="Search results" className="grid grid--cards">
            {results.map((result) => (
              <ResultCard key={result.id} result={result} query={lastQuery} onPreview={setPreviewId} />
            ))}
          </section>
        )}

        <ImportedList cards={imported} />
      </main>

      {previewId && <PreviewDialog openCardId={previewId} onClose={closePreview} onImported={onImported} />}
      <Footer />
    </div>
  );
}
