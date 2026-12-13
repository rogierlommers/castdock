import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";

import { apiRequest } from "../../api/client";
import { Button } from "../../components/Control";
import { usePlayer } from "../../player/PlayerProvider";
import { PLAYBACK_RATES } from "../../player/playbackRates";
import { FeedErrorNotice } from "./FeedErrorNotice";
import { errorMessage, feedPath, type FeedDetail, LibraryEpisodeList, MutationStatus, Pagination, refreshLibraryQueries, safeHTTPURL, usePageParameter } from "./library";

interface SpeedUpdate {
  feedId: number;
  generation: number;
  rate: number;
  version: number;
}

export function FeedPage() {
  const { id: rawId } = useParams();
  const id = Number(rawId);
  const page = usePageParameter();
  const queryClient = useQueryClient();
  const player = usePlayer();
  const navigate = useNavigate();
  const [status, setStatus] = useState("");
  const [speed, setSpeed] = useState(1);
  const [confirmingUnsubscribe, setConfirmingUnsubscribe] = useState(false);
  const [unsubscribing, setUnsubscribing] = useState(false);
  const identity = useRef({ feedId: id, generation: 1 });
  const confirmed = useRef({ feedId: id, rate: 1 });
  const pendingSpeedUpdate = useRef<SpeedUpdate | undefined>(undefined);
  const activeSpeedUpdate = useRef<SpeedUpdate | undefined>(undefined);
  const speedWorkerRunning = useRef(false);
  const latestSpeedVersion = useRef(0);
  if (identity.current.feedId !== id) {
    identity.current = { feedId: id, generation: identity.current.generation + 1 };
    confirmed.current = { feedId: id, rate: 1 };
    pendingSpeedUpdate.current = undefined;
  }
  const detail = useQuery({
    queryKey: ["feed", id, page],
    queryFn: ({ signal }) => apiRequest<FeedDetail>(`${feedPath(id)}?page=${page}` as ReturnType<typeof feedPath>, { signal }),
    enabled: Number.isSafeInteger(id) && id > 0,
  });
  useEffect(() => {
    const feed = detail.data?.feed;
    if (!feed || feed.id !== identity.current.feedId) return;
    const currentGeneration = identity.current.generation;
    const hasCurrentWrite = activeSpeedUpdate.current?.generation === currentGeneration || pendingSpeedUpdate.current?.generation === currentGeneration;
    if (hasCurrentWrite) return;
    confirmed.current = { feedId: feed.id, rate: feed.playbackSpeed };
    setSpeed(feed.playbackSpeed);
  }, [detail.data]);
  useEffect(() => { setStatus(""); setConfirmingUnsubscribe(false); }, [id]);

  const processSpeedUpdates = useCallback(async function processSpeedUpdates() {
    if (speedWorkerRunning.current) return;
    speedWorkerRunning.current = true;
    try {
      while (pendingSpeedUpdate.current) {
        const update = pendingSpeedUpdate.current;
        pendingSpeedUpdate.current = undefined;
        activeSpeedUpdate.current = update;
        try {
          await apiRequest<void>(feedPath(update.feedId, "/playback-options"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ playbackSpeed: update.rate }) });
          player.applyConfirmedFeedRate(update.feedId, update.rate);
          const current = identity.current.feedId === update.feedId && identity.current.generation === update.generation;
          if (!current) continue;
          confirmed.current = { feedId: update.feedId, rate: update.rate };
          if (latestSpeedVersion.current === update.version) {
            setSpeed(update.rate);
            setStatus(`Playback speed saved at ${update.rate}×.`);
            try { await refreshLibraryQueries(queryClient); }
            catch { /* The accepted write remains authoritative while queries retry later. */ }
          }
        } catch {
          const current = identity.current.feedId === update.feedId && identity.current.generation === update.generation;
          if (!current || latestSpeedVersion.current !== update.version) continue;
          const rollback = confirmed.current.feedId === update.feedId ? confirmed.current.rate : 1;
          setSpeed(rollback);
          setStatus("Playback speed could not be saved. The previous speed was restored.");
        } finally {
          if (activeSpeedUpdate.current === update) activeSpeedUpdate.current = undefined;
        }
      }
    } finally {
      speedWorkerRunning.current = false;
    }
  }, [player, queryClient]);

  if (!Number.isSafeInteger(id) || id < 1) return <section className="list-section"><h1 id="library-heading" tabIndex={-1}>Subscription not found</h1><p role="alert">This subscription address is invalid.</p></section>;
  if (detail.isPending) return <section className="list-section"><h1 id="library-heading" tabIndex={-1}>Subscription</h1><p role="status">Loading subscription…</p></section>;
  if (detail.isError) return <section className="list-section"><h1 id="library-heading" tabIndex={-1}>Subscription</h1><p role="alert">{errorMessage(detail.error, "We couldn’t load this subscription.")}</p><Button onClick={() => void detail.refetch()} type="button">Try again</Button></section>;
  const { feed, items, hasPrevious, hasNext } = detail.data;
  const siteURL = safeHTTPURL(feed.siteUrl);
  const imageURL = safeHTTPURL(feed.imageUrl);

  async function refreshFeed() {
    setStatus("Refreshing feed…");
    try {
      await apiRequest<{ refreshed: true }>(feedPath(id, "/refresh"), { method: "POST" });
      setStatus("Feed refreshed.");
      await refreshLibraryQueries(queryClient);
    } catch (error) { setStatus(errorMessage(error, "The subscription could not be refreshed.")); }
  }

  async function unsubscribe() {
    const title = feed.title || feed.url;
    setUnsubscribing(true);
    setStatus(`Unsubscribing from ${title}…`);
    try {
      await apiRequest<void>(feedPath(id), { method: "DELETE" });
    } catch (error) {
      setUnsubscribing(false);
      setStatus(errorMessage(error, "The subscription could not be removed."));
      return;
    }
    // The server deleted every episode of this feed, so an episode of it in
    // the player can no longer save progress.
    if (player.episode?.feedId === id) player.stop();
    queryClient.removeQueries({ queryKey: ["feed", id] });
    navigate("/library", { replace: true, state: { status: `Unsubscribed from ${title}.` } });
    try { await refreshLibraryQueries(queryClient); }
    catch { /* The deletion is authoritative while queries retry later. */ }
  }

  function changeSpeed(next: number) {
    latestSpeedVersion.current += 1;
    setSpeed(next);
    setStatus("Saving playback speed…");
    pendingSpeedUpdate.current = { feedId: id, generation: identity.current.generation, rate: next, version: latestSpeedVersion.current };
    void processSpeedUpdates();
  }

  return (
    <div className="library-content">
      <header className="podcast-header">
        {imageURL ? <img alt="" src={imageURL} /> : <span aria-hidden="true" className="artwork-placeholder feed-artwork">⌁</span>}
        <div><p className="eyebrow">Podcast</p><h1 id="library-heading" tabIndex={-1}>{feed.title || feed.url}</h1>{feed.description && <p>{feed.description}</p>}<div className="episode-actions"><Button onClick={() => void refreshFeed()} type="button">Refresh feed</Button>{siteURL && <a className="control secondary-button link-button" href={siteURL} rel="noreferrer">Publisher site</a>}</div>{feed.lastError && <FeedErrorNotice error={feed.lastError} />}</div>
      </header>
      <MutationStatus value={status} />
      <section aria-labelledby="playback-options-heading" className="list-section playback-options">
        <div><p className="eyebrow">Subscription preference</p><h2 id="playback-options-heading">Playback options</h2><p>Applied automatically to every episode from this podcast.</p></div>
        <label className="field" htmlFor="playback-speed">Playback speed<select id="playback-speed" onChange={(event) => changeSpeed(Number(event.target.value))} value={speed}>{PLAYBACK_RATES.map((value) => <option key={value} value={value}>{value}×{value === 1 ? " (normal)" : ""}</option>)}</select></label>
      </section>
      <section aria-labelledby="unsubscribe-heading" className="list-section unsubscribe-section">
        <div><p className="eyebrow">Subscription</p><h2 id="unsubscribe-heading">Unsubscribe</h2><p>Removes this podcast with all of its episodes, playback progress, and chapters. This can’t be undone.</p></div>
        {confirmingUnsubscribe
          ? <div aria-labelledby="unsubscribe-confirm-text" className="unsubscribe-confirm" role="group">
              <p id="unsubscribe-confirm-text"><strong>Unsubscribe from {feed.title || feed.url} and delete all of its data?</strong></p>
              <div className="episode-actions">
                <Button className="danger-button" disabled={unsubscribing} onClick={() => void unsubscribe()} type="button">Yes, unsubscribe</Button>
                <Button autoFocus className="secondary-button" disabled={unsubscribing} onClick={() => setConfirmingUnsubscribe(false)} type="button">Cancel</Button>
              </div>
            </div>
          : <div><Button className="secondary-button danger-text" onClick={() => setConfirmingUnsubscribe(true)} type="button">Unsubscribe…</Button></div>}
      </section>
      <section aria-label="Episodes" className="list-section"><div className="section-heading"><h2>{feed.episodeCount} episodes</h2></div><LibraryEpisodeList emptyDetail="Try refreshing this feed." emptyTitle="No episodes found" episodes={items} setStatus={setStatus} /><Pagination basePath={`/library/feeds/${id}`} hasNext={hasNext} hasPrevious={hasPrevious} page={page} /></section>
    </div>
  );
}
