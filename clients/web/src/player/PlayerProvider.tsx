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

import { apiRequest, type APIPath } from "../api/client";
import type { components } from "../api/generated";
import { registerAuthCleanup } from "../auth/AuthProvider";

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

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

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
  miniPlayerRef: React.RefObject<HTMLButtonElement | null>;
  loadEpisode: (id: number, autoplay?: boolean) => Promise<void>;
  loadCanonicalEpisode: (episode: Episode, autoplay?: boolean) => Promise<void>;
  togglePlayback: () => Promise<void>;
  seekBy: (seconds: number) => void;
  setPlaybackRate: (rate: number) => Promise<void>;
  markPlayed: () => Promise<void>;
  openExpanded: () => void;
  closeExpanded: () => void;
  stop: () => void;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);

const pathForEpisode = (id: number, suffix = "") => `/api/episodes/${id}${suffix}` as APIPath;
const pathForFeed = (id: number) => `/api/feeds/${id}/playback-options` as APIPath;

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
  const confirmedRate = useRef(1);
  const suppressSync = useRef(false);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const playbackRateRef = useRef(1);
  const completePlaybackRef = useRef<() => void>(() => undefined);
  const pendingRateUpdate = useRef<RateUpdate | undefined>(undefined);
  const rateWorkerRunning = useRef(false);
  const latestRateVersion = useRef(0);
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
    queryFn: () => apiRequest<Home>("/api/home"),
  });

  const stop = useCallback(() => {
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
  }, []);

  useEffect(() => registerAuthCleanup(stop), [stop]);

  const persistPlaybackRequest = useCallback(async (
    activeEpisode: Episode,
    audio: HTMLAudioElement,
    completed: boolean,
    playing: boolean,
  ): Promise<PlaybackResponse> => {
    const knownDuration = finiteOr(audio.duration, durationRef.current);
    const currentPosition = finiteOr(audio.currentTime, currentTimeRef.current);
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
    });
  }, []);

  const savePlayback = useCallback(async (completed = false, playing?: boolean): Promise<PlaybackResponse> => {
    const audio = audioRef.current;
    const activeEpisode = episodeRef.current;
    if (!activeEpisode || !audio || suppressSync.current || preparedSwitchId.current !== undefined) {
      return {};
    }
    try {
      const response = await persistPlaybackRequest(activeEpisode, audio, completed, playing ?? !audio.paused);
      setError("");
      return response;
    } catch {
      setError("Playback position could not be saved; CastDock will retry.");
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
      await persistPlaybackRequest(outgoingEpisode, audio, false, false);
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
  }, [applyCanonicalEpisode, clearPreparedSwitch, prepareEpisodeSwitch]);

  const loadEpisode = useCallback(async (id: number, autoplay = false) => {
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
  }, [applyCanonicalEpisode, clearPreparedSwitch, prepareEpisodeSwitch, queryClient]);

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
    if (!initiatingEpisode || !audio) return;
    setIsPlaying(false);
    let response: PlaybackResponse;
    try {
      response = await persistPlaybackRequest(initiatingEpisode, audio, true, false);
    } catch {
      if (
        selectionGeneration.current === initiatingGeneration &&
        episodeRef.current?.id === initiatingEpisode.id
      ) {
        setError("Playback position could not be saved; CastDock will retry.");
      }
      return;
    }
    try {
      await refreshPlayerQueries(queryClient, initiatingEpisode.id);
    } catch {
      // The completion response remains authoritative even if the list refresh must retry later.
    }
    const stillActive = selectionGeneration.current === initiatingGeneration &&
      episodeRef.current?.id === initiatingEpisode.id;
    if (!stillActive) return;
    const nextId = parseEpisodeId(response.nextEpisodeUrl);
    if (nextId !== undefined) {
      await loadEpisode(nextId, true);
    } else {
      stop();
    }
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
    };
    const time = () => {
      currentTimeRef.current = finiteOr(audio.currentTime, 0);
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

  const readPendingRateUpdate = useCallback((): RateUpdate | undefined => pendingRateUpdate.current, []);

  const processRateUpdates = useCallback(async () => {
    if (rateWorkerRunning.current) return;
    rateWorkerRunning.current = true;
    try {
      while (pendingRateUpdate.current) {
        const update = pendingRateUpdate.current;
        pendingRateUpdate.current = undefined;
        try {
          await apiRequest<void>(pathForFeed(update.feedId), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ playbackSpeed: update.rate }),
          });
          const active = selectionGeneration.current === update.generation && episodeRef.current?.id === update.episodeId;
          if (!active) continue;
          confirmedRate.current = update.rate;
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

  const markPlayed = useCallback(async () => {
    const initiatingEpisode = episodeRef.current;
    if (!initiatingEpisode) return;
    const initiatingGeneration = selectionGeneration.current;
    suppressSync.current = true;
    audioRef.current?.pause();
    let succeeded = false;
    try {
      await apiRequest<void>(pathForEpisode(initiatingEpisode.id, "/played"), { method: "POST" });
      succeeded = true;
    } catch {
      succeeded = false;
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
    } else {
      suppressSync.current = false;
      setError("Mark as played couldn’t be completed. Your player was kept available.");
    }
  }, [queryClient, stop]);

  const openExpanded = useCallback(() => setExpanded(true), []);
  const closeExpanded = useCallback(() => setExpanded(false), []);

  useEffect(() => configureMediaSession({ playPlayback, pausePlayback, seekBy }), [pausePlayback, playPlayback, seekBy]);

  const value = useMemo<PlayerContextValue>(() => ({
    audioRef, episode, isPlaying, currentTime, duration, playbackRate, error, rateError, isExpanded,
    miniPlayerRef, loadEpisode, loadCanonicalEpisode, togglePlayback, seekBy, setPlaybackRate, markPlayed,
    openExpanded, closeExpanded, stop,
  }), [episode, isPlaying, currentTime, duration, playbackRate, error, rateError, isExpanded, loadEpisode, loadCanonicalEpisode, togglePlayback, seekBy, setPlaybackRate, markPlayed, openExpanded, closeExpanded, stop]);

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

export { PLAYBACK_RATES };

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
async function refreshPlayerQueries(queryClient: ReturnType<typeof useQueryClient>, episodeId?: number) {
  await queryClient.invalidateQueries({ queryKey: ["home"], refetchType: "none" });
  if (episodeId !== undefined) await queryClient.invalidateQueries({ queryKey: ["episode", episodeId], refetchType: "none" });
  await queryClient.refetchQueries({ queryKey: ["home"], type: "active" });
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
