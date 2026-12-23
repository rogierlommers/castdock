import { Route, Routes } from "react-router";

import { AppShell } from "./AppShell";
import { NotFoundPage } from "./router";
import { DiscoverPage } from "../features/discover/DiscoverPage";
import { HistoryPage } from "../features/history/HistoryPage";
import { ListenPage } from "../features/listen/ListenPage";
import { LibraryRoutes } from "../features/library/LibraryRoutes";
import { SystemPage } from "../features/system/SystemPage";
import { PlayerProvider } from "../player/PlayerProvider";

export function App() {
  return (
    <PlayerProvider><Routes>
      <Route element={<AppShell />}>
        <Route
          index
          element={<ListenPage />}
        />
        <Route
          path="library/*"
          element={<LibraryRoutes />}
        />
        <Route
          path="history"
          element={<HistoryPage />}
        />
        <Route
          path="discover/*"
          element={<DiscoverPage />}
        />
        <Route
          path="system/*"
          element={<SystemPage />}
        />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes></PlayerProvider>
  );
}
