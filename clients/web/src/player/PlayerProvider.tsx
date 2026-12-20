import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { coordinateAuthoritativeRefresh } from "../api/authoritativeRefresh";
import { APIClientError, apiRequest, type APIPath } from "../api/client";
import type { components } from "../api/generated";
import { registerAuthCleanup } from "../auth/AuthProvider";
import { PLAYBACK_RATES } from "./playbackRates";

export type Episode = components["schemas"]["Episode"];
type Home = { inbox: Episode[]; upNext: Episode[]; currentPlaying?: Episode };
type PlaybackResponse = components["schemas"]["PlaybackUpdateResponse"];
interface RateUpdate {
  episodeId: number;
  feedId: number;
  generation: number;
  rate: number;
  version: number;
}

interface CompletionOperation {
  controller: AbortController;
  timer?: number;
}

interface PlayerContextValue {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  episode?: Episode;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  playbackRate: number;
  error: string;
  rateError: string;
  isExpanded: boolean;
  lastRefreshAt: number;
  refreshFailed: boolean;
  miniPlayerRef: React.RefObject<HTMLButtonElement | null>;
  loadEpisode: (id: number, autoplay?: boolean) => Promise<void>;
  loadCanonicalEpisode: (episode: Episode, autoplay?: boolean) => Promise<void>;
  togglePlayback: () => Promise<void>;
  seekBy: (seconds: number) => void;
  seekTo: (seconds: number) => void;
  setPlaybackRate: (rate: number) => Promise<void>;
  applyConfirmedFeedRate: (feedId: number, rate: number) => void;
  markPlayed: () => Promise<void>;
  openExpanded: () => void;
  closeExpanded: () => void;
  stop: () => void;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);

const pathForEpisode = (id: number, suffix = "") => `/api/episodes/${id}${suffix}` as APIPath;
const pathForFeed = (id: number) => `/api/feeds/${id}/playback-options` as APIPath;
const COMPLETION_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;

export function PlayerProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const audioRef = useRef<HTMLAudioElement>(null);
  const miniPlayerRef = useRef<HTMLButtonElement>(null);
  const episodeRef = useRef<Episode | undefined>(undefined);
  const loadedEpisodeId = useRef<number | undefined>(undefined);
  const preparedSwitchId = useRef<number | undefined>(undefined);
  const preparedSwitchGeneration = useRef<number | undefined>(undefined);
  const selectionGeneration = useRef(0);
  const selectionAbortController = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(true);
  const confirmedRate = useRef(1);
  const suppressSync = useRef(false);
  // Set from the moment an episode's media is assigned until its metadata has loaded and the
  // saved position has been applied. The element reports position 0 in between, which must
  // not be shown or saved as the listener's progress.
  const resumePending = useRef(false);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const playbackRateRef = useRef(1);
  const completePlaybackRef = useRef<() => void>(() => undefined);
  const completionOperation = useRef<CompletionOperation | undefined>(undefined);
  const pendingRateUpdate = useRef<RateUpdate | undefined>(undefined);
  const activeRateUpdate = useRef<RateUpdate | undefined>(undefined);
  const rateWorkerRunning = useRef(false);
  const latestRateVersion = useRef(0);
  const confirmedRateVersion = useRef(0);
  const lastClientUpdatedAtMs = useRef(0);
  const [episode, setEpisode] = useState<Episode>();
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setRate] = useState(1);
  const [error, setError] = useState("");
  const [rateError, setRateError] = useState("");
  const [isExpanded, setExpanded] = useState(false);

  const homeQuery = useQuery({
    queryKey: ["home"],
    queryFn: ({ signal }) => apiRequest<Home>("/api/home", { signal }),
  });

  const cancelCompletion = useCallback(() => {
    const operation = completionOperation.current;
    if (!operation) return;
    if (operation.timer !== undefined) window.clearTimeout(operation.timer);
    operation.controller.abort();
    completionOperation.current = undefined;
  }, []);

  const stop = useCallback(() => {
    cancelCompletion();
    selectionGeneration.current += 1;
    selectionAbortController.current?.abort();
    selectionAbortController.current = undefined;
    const audio = audioRef.current;
    suppressSync.current = true;
    audio?.pause();
    if (audio) {
      audio.removeAttribute("src");
      audio.load();
    }
    loadedEpisodeId.current = undefined;
    preparedSwitchId.current = undefined;
    preparedSwitchGeneration.current = undefined;
    episodeRef.current = undefined;
    resumePending.current = false;
    currentTimeRef.current = 0;
    durationRef.current = 0;
    setEpisode(undefined);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setError("");
    setRateError("");
    setExpanded(false);
    clearMediaSession();
    suppressSync.current = false;
  }, [cancelCompletion]);

  useEffect(() => registerAuthCleanup(stop), [stop]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      selectionGeneration.current += 1;
      selectionAbortController.current?.abort();
      selectionAbortController.current = undefined;
      cancelCompletion();
    };
  }, [cancelCompletion]);

  const persistPlaybackRequest = useCallback(async (
    activeEpisode: Episode,
    audio: HTMLAudioElement,
    completed: boolean,
    playing: boolean,
    signal?: AbortSignal,
  ): Promise<PlaybackResponse> => {
    const knownDuration = finiteOr(audio.duration, durationRef.current);
    const currentPosition = resumePending.current
      ? currentTimeRef.current
      : finiteOr(audio.currentTime, currentTimeRef.current);
    const position = completed ? Math.max(knownDuration, currentPosition) : currentPosition;
    const clientUpdatedAtMs = Math.max(Date.now(), lastClientUpdatedAtMs.current + 1);
    lastClientUpdatedAtMs.current = clientUpdatedAtMs;
    return apiRequest<PlaybackResponse>(pathForEpisode(activeEpisode.id, "/playback"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        position,
        duration: knownDuration,
        completed,
        playing: !completed && playing,
        clientUpdatedAt: new Date(clientUpdatedAtMs).toISOString(),
      }),
      keepalive: true,
      signal,
    });
  }, []);

  const savePlayback = useCallback(async (completed = false, playing?: boolean): Promise<PlaybackResponse> => {
    const audio = audioRef.current;
    const activeEpisode = episodeRef.current;
    const generation = selectionGeneration.current;
    if (!activeEpisode || !audio || suppressSync.current || preparedSwitchId.current !== undefined) {
      return {};
    }
    try {
      const response = await persistPlaybackRequest(activeEpisode, audio, completed, playing ?? !audio.paused);
      if (selectionGeneration.current === generation && episodeRef.current?.id === activeEpisode.id) setError("");
      return response;
    } catch {
      if (selectionGeneration.current === generation && episodeRef.current?.id === activeEpisode.id) {
        setError("Playback position could not be saved; CastDock will retry.");
      }
      return {};
    }
  }, [persistPlaybackRequest]);

  const clearPreparedSwitch = useCallback((generation: number) => {
    if (preparedSwitchGeneration.current !== generation) return;
    preparedSwitchId.current = undefined;
    preparedSwitchGeneration.current = undefined;
    suppressSync.current = false;
  }, []);

  const prepareEpisodeSwitch = useCallback(async (nextEpisodeId: number, generation: number) => {
    if (generation !== selectionGeneration.current) return false;
    preparedSwitchId.current = nextEpisodeId;
    preparedSwitchGeneration.current = generation;
    suppressSync.current = true;
    const audio = audioRef.current;
    const outgoingEpisode = episodeRef.current;
    if (audio && outgoingEpisode?.id !== nextEpisodeId) {
      audio.pause();
      setIsPlaying(false);
    }
    if (
      audio &&
      outgoingEpisode &&
      outgoingEpisode.id !== nextEpisodeId &&
      !audio.ended &&
      audio.getAttribute("src") !== null
    ) {
      try {
        await persistPlaybackRequest(outgoingEpisode, audio, false, false);
      } catch (saveError) {
        // The outgoing episode is gone (its subscription was removed elsewhere): there is no
        // position left to save, and that must not block choosing another episode.
        if (!(saveError instanceof APIClientError && saveError.status === 404)) throw saveError;
      }
    }
    return generation === selectionGeneration.current;
  }, [persistPlaybackRequest]);

  const applyCanonicalEpisode = useCallback(async (nextEpisode: Episode, autoplay: boolean, generation: number) => {
    if (generation !== selectionGeneration.current) return;
    const audio = audioRef.current;
    suppressSync.current = true;
    try {
      audio?.pause();
      if (audio) {
        audio.removeAttribute("src");
        audio.load();
      }
      loadedEpisodeId.current = nextEpisode.id;
      episodeRef.current = nextEpisode;
      resumePending.current = true;
      setEpisode(nextEpisode);
      setError("");
      setRateError("");
      currentTimeRef.current = Math.max(0, nextEpisode.positionSeconds);
      durationRef.current = Math.max(0, nextEpisode.durationSeconds);
      setCurrentTime(currentTimeRef.current);
      setDuration(durationRef.current);
      const rate = clampRate(nextEpisode.playbackSpeed);
      confirmedRate.current = rate;
      playbackRateRef.current = rate;
      setRate(rate);
      setIsPlaying(false);
      if (!audio || !nextEpisode.enclosureUrl?.trim()) {
        setError("This episode does not contain a playable audio URL.");
        return;
      }
      audio.src = nextEpisode.enclosureUrl;
      audio.defaultPlaybackRate = rate;
      audio.playbackRate = rate;
      audio.load();
      updateMediaSession(nextEpisode);
    } finally {
      clearPreparedSwitch(generation);
    }
    if (autoplay && generation === selectionGeneration.current) {
      try {
        await audio?.play();
      } catch {
        if (generation === selectionGeneration.current) {
          setError("Playback was blocked. Use Play to start this episode.");
        }
      }
    }
  }, [clearPreparedSwitch]);

  const loadCanonicalEpisode = useCallback(async (nextEpisode: Episode, autoplay = false) => {
    cancelCompletion();
    const generation = selectionGeneration.current + 1;
    selectionGeneration.current = generation;
    selectionAbortController.current?.abort();
    selectionAbortController.current = undefined;
    try {
      const prepared = await prepareEpisodeSwitch(nextEpisode.id, generation);
      if (prepared) await applyCanonicalEpisode(nextEpisode, autoplay, generation);
    } catch {
      if (generation !== selectionGeneration.current) return;
      clearPreparedSwitch(generation);
      setError("Couldn’t switch episodes because the current playback position could not be saved. Check the connection and try again.");
    }
  }, [applyCanonicalEpisode, cancelCompletion, clearPreparedSwitch, prepareEpisodeSwitch]);

  const loadEpisode = useCallback(async (id: number, autoplay = false) => {
    cancelCompletion();
    const generation = selectionGeneration.current + 1;
    selectionGeneration.current = generation;
    selectionAbortController.current?.abort();
    const controller = new AbortController();
    selectionAbortController.current = controller;
    try {
      await prepareEpisodeSwitch(id, generation);
    } catch {
      if (generation !== selectionGeneration.current) return;
      clearPreparedSwitch(generation);
      setError("Couldn’t switch episodes because the current playback position could not be saved. Check the connection and try again.");
      return;
    }
    if (generation !== selectionGeneration.current) return;
    try {
      const canonical = await apiRequest<Episode>(pathForEpisode(id), { signal: controller.signal });
      if (generation !== selectionGeneration.current) return;
      queryClient.setQueryData(["episode", id], canonical);
      await applyCanonicalEpisode(canonical, autoplay, generation);
    } catch (requestError) {
      if (generation !== selectionGeneration.current || isAbortError(requestError)) return;
      clearPreparedSwitch(generation);
      setError("This episode couldn’t be loaded. Check the connection and try again.");
    }
  }, [applyCanonicalEpisode, cancelCompletion, clearPreparedSwitch, prepareEpisodeSwitch, queryClient]);

  useEffect(() => {
    const current = homeQuery.data?.currentPlaying;
    if (current && loadedEpisodeId.current === undefined) {
      void loadEpisode(current.id, false);
    }
  }, [homeQuery.data?.currentPlaying, loadEpisode]);

  const completePlayback = useCallback(async () => {
    const initiatingEpisode = episodeRef.current;
    const initiatingGeneration = selectionGeneration.current;
    const audio = audioRef.current;
    if (!initiatingEpisode || !audio || completionOperation.current) return;
    const operation: CompletionOperation = {
      controller: new AbortController(),
    };
    completionOperation.current = operation;
    suppressSync.current = true;
    audio.pause();
    setIsPlaying(false);
    const isCurrent = () => completionOperation.current === operation &&
      mounted.current && selectionGeneration.current === initiatingGeneration && episodeRef.current?.id === initiatingEpisode.id;
    const attempt = async (retryIndex: number): Promise<void> => {
      if (!isCurrent()) return;
      let response: PlaybackResponse;
      try {
        response = await persistPlaybackRequest(initiatingEpisode, audio, true, false, operation.controller.signal);
      } catch (requestError) {
        if (!isCurrent() || isAbortError(requestError)) return;
        const delay = COMPLETION_RETRY_DELAYS_MS[retryIndex];
        if (delay === undefined) {
          setError("Playback completion could not be saved. Automatic retries stopped; use Mark as played to try again.");
          return;
        }
        setError(`Playback completion could not be saved. Retrying in ${delay / 1_000} ${delay === 1_000 ? "second" : "seconds"}…`);
        operation.timer = window.setTimeout(() => {
          operation.timer = undefined;
          void attempt(retryIndex + 1);
        }, delay);
        return;
      }
      if (!isCurrent()) return;
      setError("");
      let authoritativeHome: Home | undefined;
      try {
        authoritativeHome = await refreshPlayerQueries(
          queryClient,
          initiatingEpisode.id,
          operation.controller.signal,
          isCurrent,
        );
      } catch (refreshError) {
        if (!isCurrent() || isAbortError(refreshError)) return;
        if (retryIndex > 0 && parseEpisodeId(response.nextEpisodeUrl) === undefined) {
          try {
            const home = await apiRequest<Home>("/api/home", { signal: operation.controller.signal });
            if (!isCurrent()) return;
            queryClient.setQueryData(["home"], home);
            authoritativeHome = home;
          } catch (fallbackError) {
            if (!isCurrent() || isAbortError(fallbackError)) return;
          }
        }
      }
      if (!isCurrent()) return;
      const responseNextId = parseEpisodeId(response.nextEpisodeUrl);
      const nextId = responseNextId ?? (retryIndex > 0 ? authoritativeHome?.upNext[0]?.id : undefined);
      if (nextId !== undefined) await loadEpisode(nextId, true);
      else stop();
    };
    await attempt(0);
  }, [loadEpisode, persistPlaybackRequest, queryClient, stop]);
  completePlaybackRef.current = () => void completePlayback();

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const loaded = () => {
      const activeEpisode = episodeRef.current;
      if (!activeEpisode) return;
      const resume = Math.max(0, activeEpisode.positionSeconds);
      if (!Number.isFinite(audio.duration) || resume < Math.max(0, audio.duration - 1)) audio.currentTime = resume;
      audio.playbackRate = playbackRateRef.current;
      currentTimeRef.current = finiteOr(audio.currentTime, resume);
      durationRef.current = finiteOr(audio.duration, activeEpisode.durationSeconds);
      setCurrentTime(currentTimeRef.current);
      setDuration(durationRef.current);
      resumePending.current = false;
    };
    const time = () => {
      if (!resumePending.current) currentTimeRef.current = finiteOr(audio.currentTime, 0);
      durationRef.current = finiteOr(audio.duration, durationRef.current);
      setCurrentTime(currentTimeRef.current);
      setDuration(durationRef.current);
    };
    const play = () => { setIsPlaying(true); void savePlayback(false); };
    const pause = () => { setIsPlaying(false); void savePlayback(false); };
    const seeked = () => { time(); void savePlayback(false); };
    const ended = () => completePlaybackRef.current();
    const mediaError = () => setError("This browser couldn’t play the episode audio.");
    audio.addEventListener("loadedmetadata", loaded);
    audio.addEventListener("timeupdate", time);
    audio.addEventListener("durationchange", time);
    audio.addEventListener("play", play);
    audio.addEventListener("pause", pause);
    audio.addEventListener("seeked", seeked);
    audio.addEventListener("ended", ended);
    audio.addEventListener("error", mediaError);
    return () => {
      audio.removeEventListener("loadedmetadata", loaded);
      audio.removeEventListener("timeupdate", time);
      audio.removeEventListener("durationchange", time);
      audio.removeEventListener("play", play);
      audio.removeEventListener("pause", pause);
      audio.removeEventListener("seeked", seeked);
      audio.removeEventListener("ended", ended);
      audio.removeEventListener("error", mediaError);
    };
  }, [savePlayback]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const audio = audioRef.current;
      if (audio && !audio.paused && !audio.ended) void savePlayback(false);
    }, 5_000);
    const pagehide = () => void savePlayback(false);
    window.addEventListener("pagehide", pagehide);
    return () => { window.clearInterval(timer); window.removeEventListener("pagehide", pagehide); };
  }, [savePlayback]);

  const playPlayback = useCallback(async () => {
    const audio = audioRef.current;
    const activeEpisode = episodeRef.current;
    if (!audio || !activeEpisode?.enclosureUrl?.trim() || !audio.paused) return;
    try { await audio.play(); } catch { setError("Playback was blocked. Use Play to try again."); }
  }, []);

  const pausePlayback = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || audio.paused) return;
    audio.pause();
  }, []);

  const togglePlayback = useCallback(async () => {
    if (audioRef.current?.paused) await playPlayback();
    else pausePlayback();
  }, [pausePlayback, playPlayback]);

  const seekBy = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const maximum = Number.isFinite(audio.duration) ? audio.duration : audio.currentTime + Math.max(0, seconds);
    audio.currentTime = Math.max(0, Math.min(maximum, finiteOr(audio.currentTime, 0) + seconds));
    currentTimeRef.current = audio.currentTime;
    setCurrentTime(audio.currentTime);
    void savePlayback(false);
  }, [savePlayback]);

  const seekTo = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(seconds)) return;
    const maximum = Number.isFinite(audio.duration) ? audio.duration : Math.max(seconds, 0);
    audio.currentTime = Math.max(0, Math.min(maximum, seconds));
    currentTimeRef.current = audio.currentTime;
    setCurrentTime(audio.currentTime);
    void savePlayback(false);
  }, [savePlayback]);

  const readPendingRateUpdate = useCallback((): RateUpdate | undefined => pendingRateUpdate.current, []);

  const processRateUpdates = useCallback(async () => {
    if (rateWorkerRunning.current) return;
    rateWorkerRunning.current = true;
    try {
      while (pendingRateUpdate.current) {
        const update = pendingRateUpdate.current;
        pendingRateUpdate.current = undefined;
        activeRateUpdate.current = update;
        try {
          try {
            await apiRequest<void>(pathForFeed(update.feedId), {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ playbackSpeed: update.rate }),
            });
            const active = selectionGeneration.current === update.generation && episodeRef.current?.id === update.episodeId;
            if (!active) continue;
            if (update.version >= confirmedRateVersion.current) {
              confirmedRate.current = update.rate;
              confirmedRateVersion.current = update.version;
            }
            const pending = readPendingRateUpdate();
            const newerPending = pending?.episodeId === update.episodeId && pending.generation === update.generation;
            if (!newerPending && latestRateVersion.current === update.version) {
              setRateError("");
              await refreshPlayerQueries(queryClient, update.episodeId);
            }
          } catch {
            const active = selectionGeneration.current === update.generation && episodeRef.current?.id === update.episodeId;
            if (!active) continue;
            const pending = readPendingRateUpdate();
            const newerPending = pending?.episodeId === update.episodeId && pending.generation === update.generation;
            if (newerPending || latestRateVersion.current !== update.version) continue;
            playbackRateRef.current = confirmedRate.current;
            setRate(confirmedRate.current);
            if (audioRef.current) audioRef.current.playbackRate = confirmedRate.current;
            setRateError("Playback speed could not be saved. The previous speed was restored.");
            await refreshPlayerQueries(queryClient, update.episodeId);
          }
        } finally {
          if (activeRateUpdate.current === update) activeRateUpdate.current = undefined;
        }
      }
    } finally {
      rateWorkerRunning.current = false;
    }
  }, [queryClient, readPendingRateUpdate]);

  const setPlaybackRate = useCallback(async (rate: number) => {
    const activeEpisode = episodeRef.current;
    if (!activeEpisode || !PLAYBACK_RATES.includes(rate as typeof PLAYBACK_RATES[number])) return;
    const generation = selectionGeneration.current;
    latestRateVersion.current += 1;
    playbackRateRef.current = rate;
    setRate(rate);
    if (audioRef.current) audioRef.current.playbackRate = rate;
    setRateError("");
    pendingRateUpdate.current = {
      episodeId: activeEpisode.id,
      feedId: activeEpisode.feedId,
      generation,
      rate,
      version: latestRateVersion.current,
    };
    await processRateUpdates();
  }, [processRateUpdates]);

  const applyConfirmedFeedRate = useCallback((feedId: number, rate: number) => {
    const activeEpisode = episodeRef.current;
    if (activeEpisode?.feedId !== feedId) return;
    if (pendingRateUpdate.current?.feedId === feedId) pendingRateUpdate.current = undefined;
    latestRateVersion.current += 1;
    const version = latestRateVersion.current;
    confirmedRateVersion.current = version;
    confirmedRate.current = rate;
    playbackRateRef.current = rate;
    setRate(rate);
    setRateError("");
    if (audioRef.current) audioRef.current.playbackRate = rate;
    if (activeRateUpdate.current?.feedId === feedId) {
      pendingRateUpdate.current = {
        episodeId: activeEpisode.id,
        feedId,
        generation: selectionGeneration.current,
        rate,
        version,
      };
    }
  }, []);

  const markPlayed = useCallback(async () => {
    const initiatingEpisode = episodeRef.current;
    if (!initiatingEpisode) return;
    const initiatingGeneration = selectionGeneration.current;
    cancelCompletion();
    suppressSync.current = true;
    audioRef.current?.pause();
    let succeeded = false;
    let canonical: Episode | undefined;
    let reconciliationFailed = false;
    try {
      await apiRequest<void>(pathForEpisode(initiatingEpisode.id, "/played"), { method: "POST" });
      succeeded = true;
    } catch {
      try {
        canonical = await apiRequest<Episode>(pathForEpisode(initiatingEpisode.id));
        queryClient.setQueryData(["episode", initiatingEpisode.id], canonical);
        succeeded = canonical.completed;
      } catch {
        reconciliationFailed = true;
      }
    }
    try {
      await refreshPlayerQueries(queryClient, initiatingEpisode.id);
    } catch {
      // The mutation result still determines local player handling; queries remain invalidated.
    }
    const stillActive = selectionGeneration.current === initiatingGeneration &&
      episodeRef.current?.id === initiatingEpisode.id;
    if (!stillActive) return;
    if (succeeded) {
      stop();
    } else if (reconciliationFailed) {
      setError("Mark as played may have completed, but CastDock couldn’t confirm it. The player is paused to protect server progress; use Mark as played to retry.");
    } else {
      suppressSync.current = false;
      setError("Mark as played couldn’t be completed. Your player was kept available.");
    }
  }, [cancelCompletion, queryClient, stop]);

  const openExpanded = useCallback(() => setExpanded(true), []);
  const closeExpanded = useCallback(() => setExpanded(false), []);

  useEffect(() => configureMediaSession({ playPlayback, pausePlayback, seekBy }), [pausePlayback, playPlayback, seekBy]);

  const value = useMemo<PlayerContextValue>(() => ({
    audioRef, episode, isPlaying, currentTime, duration, playbackRate, error, rateError, isExpanded,
    lastRefreshAt: homeQuery.dataUpdatedAt,
    refreshFailed: homeQuery.isError,
    miniPlayerRef, loadEpisode, loadCanonicalEpisode, togglePlayback, seekBy, seekTo, setPlaybackRate, applyConfirmedFeedRate, markPlayed,
    openExpanded, closeExpanded, stop,
  }), [episode, isPlaying, currentTime, duration, playbackRate, error, rateError, isExpanded, homeQuery.dataUpdatedAt, homeQuery.isError, loadEpisode, loadCanonicalEpisode, togglePlayback, seekBy, seekTo, setPlaybackRate, applyConfirmedFeedRate, markPlayed, openExpanded, closeExpanded, stop]);

  return (
    <PlayerContext.Provider value={value}>
      <audio data-testid="castdock-audio" preload="metadata" ref={audioRef} />
      {children}
    </PlayerContext.Provider>
  );
}

export function usePlayer(): PlayerContextValue {
  const value = useContext(PlayerContext);
  if (!value) throw new Error("usePlayer must be used within PlayerProvider.");
  return value;
}

export { PLAYBACK_RATES } from "./playbackRates";

function clampRate(rate: number) { return Math.min(3, Math.max(0.5, Number.isFinite(rate) ? rate : 1)); }
function finiteOr(value: number, fallback: number) { return Number.isFinite(value) && value >= 0 ? value : fallback; }
function parseEpisodeId(url?: string) {
  if (!url) return undefined;
  const id = Number(url.split("/").filter(Boolean).at(-1));
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}
function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}
async function refreshPlayerQueries(
  queryClient: ReturnType<typeof useQueryClient>,
  episodeId?: number,
  signal?: AbortSignal,
  shouldApply: () => boolean = () => true,
): Promise<Home | undefined> {
  return coordinateAuthoritativeRefresh(queryClient, () => refreshPlayerQueriesRaw(queryClient, episodeId, signal, shouldApply));
}

async function refreshPlayerQueriesRaw(
  queryClient: ReturnType<typeof useQueryClient>,
  episodeId?: number,
  signal?: AbortSignal,
  shouldApply: () => boolean = () => true,
): Promise<Home | undefined> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["home"], refetchType: "none" }),
    episodeId === undefined ? Promise.resolve() : queryClient.invalidateQueries({ queryKey: ["episode", episodeId], refetchType: "none" }),
    queryClient.invalidateQueries({ queryKey: ["feeds"], refetchType: "none" }),
    queryClient.invalidateQueries({ queryKey: ["feed"], refetchType: "none" }),
  ]);
  if (!shouldApply()) return undefined;
  if (signal === undefined) {
    await Promise.all([
      queryClient.refetchQueries({ queryKey: ["home"], type: "active" }, { cancelRefetch: true }),
      queryClient.refetchQueries({ queryKey: ["feeds"], type: "active" }, { cancelRefetch: true }),
      queryClient.refetchQueries({ queryKey: ["feed"], type: "active" }, { cancelRefetch: true }),
    ]);
    return shouldApply() ? queryClient.getQueryData<Home>(["home"]) : undefined;
  }
  await queryClient.cancelQueries({ queryKey: ["home"] });
  if (!shouldApply()) return undefined;
  const home = await apiRequest<Home>("/api/home", { signal });
  if (!shouldApply()) return undefined;
  queryClient.setQueryData(["home"], home);
  await Promise.all([
    queryClient.refetchQueries({ queryKey: ["feeds"], type: "active" }, { cancelRefetch: true }),
    queryClient.refetchQueries({ queryKey: ["feed"], type: "active" }, { cancelRefetch: true }),
  ]);
  return shouldApply() ? home : undefined;
}
function updateMediaSession(episode: Episode) {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: episode.title,
      album: episode.podcastTitle,
      artwork: episode.imageUrl ? [{ src: episode.imageUrl }] : undefined,
    });
  } catch { /* Progressive enhancement only. */ }
}
function clearMediaSession() {
  if (!("mediaSession" in navigator)) return;
  try { navigator.mediaSession.metadata = null; } catch { /* Progressive enhancement only. */ }
}
function configureMediaSession(actions: { playPlayback: () => Promise<void>; pausePlayback: () => void; seekBy: (seconds: number) => void }) {
  if (!("mediaSession" in navigator)) return;
  const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
    ["play", () => void actions.playPlayback()], ["pause", () => actions.pausePlayback()],
    ["seekbackward", () => actions.seekBy(-15)], ["seekforward", () => actions.seekBy(15)],
  ];
  for (const [name, handler] of handlers) {
    try { navigator.mediaSession.setActionHandler(name, handler); } catch { /* Unsupported action. */ }
  }
}
