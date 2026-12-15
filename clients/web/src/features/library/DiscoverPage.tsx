import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { APIClientError, apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { Button } from "../../components/Control";
import { formatDate, formatDuration, formatRelativeTime } from "../../lib/formatters";
import { plural } from "./ImportExportPage";
import { errorMessage, MutationStatus, safeHTTPURL, subscribeToFeed } from "./library";

type DiscoveryInfo = components["schemas"]["DiscoveryInfo"];
type DirectoryPodcast = components["schemas"]["DirectoryPodcast"];
type DirectoryPodcastList = components["schemas"]["DirectoryPodcastList"];
type DirectoryCategoryList = components["schemas"]["DirectoryCategoryList"];
type DirectoryPreview = components["schemas"]["DirectoryPreview"];

const searchDebounceMilliseconds = 400;
const minimumSearchLength = 2;
const countryStorageKey = "castdock.discoverCountry";
const languageStorageKey = "castdock.discoverLanguage";

/** A curated set rather than every ISO code; labels come from the browser's locale. */
const countryCodes = ["ar", "at", "au", "be", "br", "ca", "ch", "cl", "co", "cz", "de", "dk", "es", "fi", "fr", "gb", "ie", "in", "it", "jp", "kr", "mx", "nl", "no", "nz", "pl", "pt", "se", "tr", "us", "za"] as const;
const languageCodes = ["ar", "cs", "da", "de", "en", "es", "fi", "fr", "hi", "it", "ja", "ko", "nl", "no", "pl", "pt", "ru", "sv", "tr", "uk", "zh"] as const;

function displayOptions(codes: readonly string[], type: "region" | "language") {
  let names: Intl.DisplayNames | undefined;
  try { names = new Intl.DisplayNames(undefined, { type }); } catch { names = undefined; }
  return codes
    .map((code) => ({ value: code, label: names?.of(type === "region" ? code.toUpperCase() : code) ?? code.toUpperCase() }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function storedCode(key: string, allowed: readonly string[]) {
  try {
    const value = window.localStorage.getItem(key) ?? "";
    return allowed.includes(value) ? value : "";
  } catch { return ""; }
}

function storeCode(key: string, value: string) {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch { /* The choice still applies for this visit. */ }
}

export function DiscoverPage() {
  const info = useQuery({ queryKey: ["discover-info"], queryFn: ({ signal }) => apiRequest<DiscoveryInfo>("/api/discover", { signal }), staleTime: Infinity });
  return (
    <div className="library-content">
      <header className="library-heading"><div><p className="eyebrow">Discover</p><h1 id="library-heading" tabIndex={-1}>Find podcasts</h1><p>{info.data?.provider ? `Search ${info.data.provider} for new shows and subscribe in one step.` : "Search a podcast directory for new shows and subscribe in one step."}</p></div></header>
      {info.isPending && <div className="list-section" role="status">Loading the podcast directory…</div>}
      {info.isError && <div className="list-section"><p role="alert">{errorMessage(info.error, "We couldn’t reach the podcast directory.")}</p><Button onClick={() => void info.refetch()} type="button">Try again</Button></div>}
      {info.data && (info.data.enabled
        ? <Discover info={info.data} />
        : <div className="empty-state" role="status"><h2>Discovery is turned off</h2><p>Set <code>CASTDOCK_DISCOVERY_PROVIDER</code> to <code>auto</code>, <code>apple</code> or <code>podcastindex</code> on the server to search for podcasts. You can still add a feed by URL on Subscriptions.</p></div>)}
    </div>
  );
}

function Discover({ info }: { info: DiscoveryInfo }) {
  const { countryFilter, languageFilter, categories: hasCategories } = info.capabilities;
  const [draft, setDraft] = useState("");
  const [term, setTerm] = useState("");
  const [country, setCountry] = useState(() => (countryFilter ? storedCode(countryStorageKey, countryCodes) : ""));
  const [language, setLanguage] = useState(() => (languageFilter ? storedCode(languageStorageKey, languageCodes) : ""));
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const countries = useMemo(() => displayOptions(countryCodes, "region"), []);
  const languages = useMemo(() => displayOptions(languageCodes, "language"), []);

  useEffect(() => {
    const next = draft.trim().replace(/\s+/g, " ");
    if (next === term) return;
    const timer = window.setTimeout(() => setTerm(next), searchDebounceMilliseconds);
    return () => window.clearTimeout(timer);
  }, [draft, term]);

  const searching = term.length >= minimumSearchLength;
  const filters = new URLSearchParams();
  if (country) filters.set("country", country);
  if (language) filters.set("lang", language);

  const results = useQuery({
    queryKey: searching ? ["discover-search", term, country, language] : ["discover-trending", category, country, language],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams(filters);
      if (searching) {
        params.set("q", term);
        return apiRequest<DirectoryPodcastList>(`/api/discover/search?${params.toString()}` as "/api/discover/search", { signal });
      }
      if (category) params.set("category", category);
      const query = params.toString();
      return apiRequest<DirectoryPodcastList>((query ? `/api/discover/trending?${query}` : "/api/discover/trending") as "/api/discover/trending", { signal });
    },
    enabled: searching || info.capabilities.trending,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  });
  const categories = useQuery({
    queryKey: ["discover-categories"],
    queryFn: ({ signal }) => apiRequest<DirectoryCategoryList>("/api/discover/categories", { signal }),
    enabled: hasCategories,
    staleTime: Infinity,
  });

  function submit() {
    setTerm(draft.trim().replace(/\s+/g, " "));
  }

  const heading = searching ? "Results" : "Trending";
  const items = results.data?.items ?? [];
  return (
    <>
      <MutationStatus value={status} />
      <div className="library-toolbar discover-toolbar">
        <form className="library-search" onSubmit={(event) => { event.preventDefault(); submit(); }} role="search">
          <label className="visually-hidden" htmlFor="discover-search">Search the podcast directory</label>
          <input autoComplete="off" id="discover-search" onChange={(event) => setDraft(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Escape") { setDraft(""); setTerm(""); } }} placeholder="Search podcasts by name or host" type="search" value={draft} />
        </form>
        {countryFilter && (
          <label className="library-sort" htmlFor="discover-country">
            <span>Country</span>
            <select id="discover-country" onChange={(event) => { const value = event.currentTarget.value; setCountry(value); storeCode(countryStorageKey, value); }} value={country}>
              <option value="">Any country</option>
              {countries.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        )}
        {languageFilter && (
          <label className="library-sort" htmlFor="discover-language">
            <span>Language</span>
            <select id="discover-language" onChange={(event) => { const value = event.currentTarget.value; setLanguage(value); storeCode(languageStorageKey, value); }} value={language}>
              <option value="">Any language</option>
              {languages.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        )}
        {!searching && hasCategories && (categories.data?.items.length ?? 0) > 0 && (
          <label className="library-sort" htmlFor="discover-category">
            <span>Category</span>
            <select id="discover-category" onChange={(event) => setCategory(event.currentTarget.value)} value={category}>
              <option value="">All categories</option>
              {categories.data?.items.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
          </label>
        )}
      </div>
      <section aria-busy={results.isFetching} aria-labelledby="discover-results-heading" className="list-section search-results">
        <h2 id="discover-results-heading">{heading} {results.data && <span className="secondary-text" aria-live="polite">{items.length}</span>}</h2>
        {draft.trim().length > 0 && draft.trim().length < minimumSearchLength && <p className="secondary-text">Type at least {minimumSearchLength} characters to search.</p>}
        {!searching && !info.capabilities.trending && <p className="secondary-text">Type a podcast name to search.</p>}
        {results.isPending && results.fetchStatus !== "idle" && <p role="status">{searching ? "Searching…" : "Loading trending podcasts…"}</p>}
        {results.isError && <><p role="alert">{directoryErrorMessage(results.error)}</p><Button onClick={() => void results.refetch()} type="button">Try again</Button></>}
        {results.data && (items.length === 0
          ? <div className="empty-state" role="status"><h3>{searching ? `No podcasts match “${term}”` : "Nothing trending right now"}</h3><p>{searching ? "Try a different name, or another country or language." : "Try another filter, or search by name."}</p></div>
          : <ul className="discover-grid">{items.map((podcast) => <DirectoryTile key={podcast.feedUrl} podcast={podcast} setStatus={setStatus} />)}</ul>)}
      </section>
    </>
  );
}

function directoryErrorMessage(error: unknown) {
  if (error instanceof APIClientError && error.code === "directory_unavailable") return "The podcast directory is busy. Try again in a minute.";
  return errorMessage(error, "We couldn’t reach the podcast directory.");
}

function DirectoryTile({ podcast, setStatus }: { podcast: DirectoryPodcast; setStatus: (value: string) => void }) {
  const queryClient = useQueryClient();
  const [subscribed, setSubscribed] = useState(podcast.subscribed);
  const [subscribing, setSubscribing] = useState(false);
  const [open, setOpen] = useState(false);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const artwork = safeHTTPURL(podcast.artworkUrl);
  const title = podcast.title || hostOf(podcast.feedUrl);

  useEffect(() => { if (podcast.subscribed) setSubscribed(true); }, [podcast.subscribed]);

  async function subscribe() {
    setSubscribing(true);
    setStatus(`Subscribing to ${title}…`);
    try {
      const { message } = await subscribeToFeed(podcast.feedUrl, queryClient);
      setSubscribed(true);
      setStatus(message);
      // Directory answers carry each show's subscribed flag; mark cached ones stale.
      void queryClient.invalidateQueries({ queryKey: ["discover-search"] });
      void queryClient.invalidateQueries({ queryKey: ["discover-trending"] });
      void queryClient.invalidateQueries({ queryKey: ["discover-preview", podcast.feedUrl] });
    } catch (error) {
      setStatus(errorMessage(error, `${title} couldn’t be added.`));
    } finally {
      setSubscribing(false);
    }
  }

  function close() {
    setOpen(false);
    queueMicrotask(() => detailsButton.current?.focus());
  }

  const facts = factsLine(podcast.episodeCount, podcast.lastUpdated);
  const category = podcast.categories[0];
  const subscribeControl = subscribed
    ? <span className="discover-subscribed"><span aria-hidden="true">✓</span> Subscribed</span>
    : <button aria-label={`Subscribe to ${title}`} className="discover-subscribe" disabled={subscribing} onClick={() => void subscribe()} type="button">
      <svg aria-hidden="true" fill="none" focusable="false" height="14" stroke="currentColor" strokeLinecap="round" strokeWidth="2.2" viewBox="0 0 24 24" width="14"><path d="M12 5v14M5 12h14" /></svg>
      Subscribe
    </button>;
  return (
    <li className="discover-tile">
      <div className="discover-tile-main">
        {artwork ? <img alt="" loading="lazy" referrerPolicy="no-referrer" src={artwork} /> : <span aria-hidden="true" className="artwork-placeholder">⌁</span>}
        <div className="discover-tile-text">
          <h3 className="discover-tile-title">{title}</h3>
          {podcast.author && <p className="discover-tile-author">{podcast.author}</p>}
          {facts && <p className="discover-tile-facts" title={podcast.lastUpdated ? `Latest episode ${formatDate(podcast.lastUpdated)}` : undefined}>{facts}</p>}
        </div>
      </div>
      {podcast.description && <p className="discover-tile-description">{podcast.description}</p>}
      <div className="discover-tile-footer">
        <button aria-haspopup="dialog" aria-label={`Show details for ${title}`} className="discover-details-toggle" onClick={() => setOpen(true)} ref={detailsButton} type="button">
          Details
          <svg aria-hidden="true" fill="none" focusable="false" height="14" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" width="14"><path d="m9 6 6 6-6 6" /></svg>
        </button>
        {category && <span className="discover-category">{category}</span>}
        {subscribeControl}
      </div>
      {open && createPortal(<DirectoryDialog onClose={close} podcast={podcast} subscribeControl={subscribeControl} title={title} />, document.body)}
    </li>
  );
}

function factsLine(episodeCount: number | undefined, lastUpdated: string | undefined) {
  const facts = [
    episodeCount ? plural(episodeCount, "episode") : "",
    lastUpdated ? `latest ${formatRelativeTime(lastUpdated)}` : "",
  ].filter(Boolean).join(" · ");
  return facts.charAt(0).toUpperCase() + facts.slice(1);
}

/** Show details in a modal: the directory's summary at once, then the show's own feed. */
function DirectoryDialog({ podcast, title, subscribeControl, onClose }: { podcast: DirectoryPodcast; title: string; subscribeControl: ReactNode; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const preview = useQuery({
    queryKey: ["discover-preview", podcast.feedUrl],
    queryFn: ({ signal }) => apiRequest<DirectoryPreview>(`/api/discover/preview?${new URLSearchParams({ url: podcast.feedUrl }).toString()}` as "/api/discover/preview", { signal }),
    staleTime: 60 * 60_000,
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    const focusables = () => Array.from(dialog?.querySelectorAll<HTMLElement>("button:not([disabled]), a[href]") ?? []);
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0]; const last = items.at(-1)!;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", keydown);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", keydown); document.body.style.overflow = overflow; };
  }, [onClose]);

  const artwork = safeHTTPURL(podcast.artworkUrl);
  const site = safeHTTPURL(preview.data?.siteUrl);
  const description = preview.data?.description || podcast.description;
  const facts = factsLine(preview.data?.episodeCount || podcast.episodeCount, preview.data?.lastPublished ?? podcast.lastUpdated);
  return (
    <div className="discover-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div aria-labelledby={headingId} aria-modal="true" className="discover-dialog" ref={dialogRef} role="dialog">
        <button aria-label="Close details" autoFocus className="discover-dialog-close" onClick={onClose} type="button">
          <svg aria-hidden="true" fill="none" focusable="false" height="18" stroke="currentColor" strokeLinecap="round" strokeWidth="2" viewBox="0 0 24 24" width="18"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
        <header className="discover-dialog-header">
          {artwork ? <img alt="" referrerPolicy="no-referrer" src={artwork} /> : <span aria-hidden="true" className="artwork-placeholder">⌁</span>}
          <div className="discover-dialog-heading">
            <h2 id={headingId}>{title}</h2>
            {podcast.author && <p className="secondary-text">{podcast.author}</p>}
            {facts && <p className="secondary-text discover-dialog-facts">{facts}</p>}
            <div className="discover-dialog-actions">{subscribeControl}</div>
          </div>
        </header>
        {podcast.categories.length > 0 && <ul aria-label="Categories" className="discover-dialog-categories">{podcast.categories.slice(0, 4).map((category) => <li className="discover-category" key={category}>{category}</li>)}</ul>}
        <div aria-busy={preview.isFetching} className="discover-dialog-body">
          {description
            ? <p className="discover-dialog-description">{description}</p>
            : preview.data && <p className="secondary-text">This show has no description.</p>}
          {preview.isPending && <p className="secondary-text" role="status">Loading show details…</p>}
          {preview.isError && <p className="discover-details-error" role="alert">{errorMessage(preview.error, "The show’s details couldn’t be loaded.")} <button className="link-like" onClick={() => void preview.refetch()} type="button">Try again</button></p>}
          {preview.data && <>
            {site && <p className="discover-dialog-site"><a href={site} rel="noopener noreferrer" target="_blank">Visit website</a></p>}
            {preview.data.latestEpisodes.length > 0 && <section aria-labelledby={`${headingId}-episodes`} className="discover-dialog-episodes">
              <h3 id={`${headingId}-episodes`}>Recent episodes</h3>
              <ul className="discover-episodes">
                {preview.data.latestEpisodes.map((episode, index) => (
                  <li key={`${index}-${episode.title}`}>
                    <span className="discover-episode-title">{episode.title}</span>
                    <span className="secondary-text">{[episode.publishedAt ? formatDate(episode.publishedAt) : "", episode.durationSeconds ? formatDuration(episode.durationSeconds) : ""].filter(Boolean).join(" · ")}</span>
                  </li>
                ))}
              </ul>
            </section>}
          </>}
        </div>
      </div>
    </div>
  );
}

function hostOf(url: string) {
  try { return new URL(url).host || url; } catch { return url; }
}
