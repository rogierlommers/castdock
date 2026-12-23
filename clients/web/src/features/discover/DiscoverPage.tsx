import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, NavLink, Route, Routes } from "react-router";

import { APIClientError, apiRequest } from "../../api/client";
import type { components } from "../../api/generated";
import { Button } from "../../components/Control";
import { formatDate } from "../../lib/formatters";
import { errorMessage, MutationStatus, safeHTTPURL, subscribeToFeed } from "../library/library";
import { SavedPage } from "./SavedPage";
import { factsLine, hostOf, PodcastDialog, refreshSavedState, removeSavedPodcast, savePodcastForLater, SaveToggle, type DirectoryPodcast } from "./shared";

type DiscoveryInfo = components["schemas"]["DiscoveryInfo"];
type DirectoryPodcastList = components["schemas"]["DirectoryPodcastList"];
type DirectoryCategoryList = components["schemas"]["DirectoryCategoryList"];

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

const links = [
  { to: "/discover", label: "Directory", end: true },
  { to: "/discover/saved", label: "Saved for later", end: false },
] as const;

export function DiscoverPage() {
  return (
    <div className="discover-page">
      <header className="page-heading">
        <h1 id="discover-heading" tabIndex={-1}>Discover</h1>
        <p>Find new shows in the podcast directory, subscribe in one click, or save a show for later.</p>
      </header>
      <nav aria-label="Discover" className="library-nav">
        {links.map((link) => <NavLink className={({ isActive }) => `library-nav-link${isActive ? " active" : ""}`} end={link.end} key={link.to} to={link.to}>{link.label}</NavLink>)}
      </nav>
      <Routes>
        <Route index element={<DirectoryPage />} />
        {/* The saved list is the server's own, so it works without a podcast directory. */}
        <Route path="saved" element={<SavedPage />} />
        <Route path="*" element={<section className="list-section"><h2>Discover page not found</h2><p>The requested Discover page isn’t available.</p></section>} />
      </Routes>
    </div>
  );
}

function DirectoryPage() {
  const info = useQuery({ queryKey: ["discover-info"], queryFn: ({ signal }) => apiRequest<DiscoveryInfo>("/api/discover", { signal }), staleTime: Infinity });
  return (
    <>
      {info.isPending && <div className="list-section" role="status">Loading the podcast directory…</div>}
      {info.isError && <div className="list-section"><p role="alert">{errorMessage(info.error, "We couldn’t reach the podcast directory.")}</p><Button onClick={() => void info.refetch()} type="button">Try again</Button></div>}
      {info.data && (info.data.enabled
        ? <Discover info={info.data} />
        : <div className="empty-state" role="status"><h2>Discovery is turned off</h2><p>Set <code>CASTDOCK_DISCOVERY_PROVIDER</code> to <code>auto</code>, <code>apple</code> or <code>podcastindex</code> on the server to search for podcasts. You can still add a feed by URL on <Link to="/library">Podcasts</Link>.</p></div>)}
    </>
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
  const [savedId, setSavedId] = useState(podcast.savedId);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const artwork = safeHTTPURL(podcast.artworkUrl);
  const title = podcast.title || hostOf(podcast.feedUrl);

  useEffect(() => { if (podcast.subscribed) setSubscribed(true); }, [podcast.subscribed]);
  // The saved list is shared with other clients and the Saved for later page: follow the server's answer.
  useEffect(() => { setSavedId(podcast.savedId); }, [podcast.savedId]);

  async function subscribe() {
    setSubscribing(true);
    setStatus(`Subscribing to ${title}…`);
    try {
      const { message } = await subscribeToFeed(podcast.feedUrl, queryClient);
      setSubscribed(true);
      // Subscribing takes the show off the saved list on the server.
      setSavedId(undefined);
      setStatus(message);
      // Directory answers carry each show's subscribed flag; mark cached ones stale.
      refreshSavedState(queryClient);
      void queryClient.invalidateQueries({ queryKey: ["discover-preview", podcast.feedUrl] });
    } catch (error) {
      setStatus(errorMessage(error, `${title} couldn’t be added.`));
    } finally {
      setSubscribing(false);
    }
  }

  async function toggleSaved() {
    setSaving(true);
    try {
      if (savedId) {
        await removeSavedPodcast(savedId);
        setSavedId(undefined);
        setStatus(`Removed ${title} from Saved for later.`);
      } else {
        const saved = await savePodcastForLater(podcast);
        setSavedId(saved.id);
        setStatus(`Saved ${title} for later.`);
      }
      refreshSavedState(queryClient);
    } catch (error) {
      if (error instanceof APIClientError && error.code === "already_subscribed") {
        setSubscribed(true);
        refreshSavedState(queryClient);
      }
      setStatus(errorMessage(error, savedId ? `${title} couldn’t be removed from Saved for later.` : `${title} couldn’t be saved.`));
    } finally {
      setSaving(false);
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
  // A subscribed show has nothing to save for later.
  const saveControl = (labeled: boolean) => !subscribed && <SaveToggle busy={saving} labeled={labeled} onToggle={() => void toggleSaved()} saved={savedId !== undefined} title={title} />;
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
        {saveControl(false)}
        {subscribeControl}
      </div>
      {open && createPortal(<PodcastDialog actions={<>{subscribeControl}{saveControl(true)}</>} onClose={close} podcast={podcast} title={title} />, document.body)}
    </li>
  );
}
