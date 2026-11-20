import { Route, Routes } from "react-router";

import { AppShell } from "./AppShell";
import { NotFoundPage, RoutePlaceholder } from "./router";

export function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route
          index
          element={<RoutePlaceholder headingId="listen-heading" title="Listen">Listening content will appear here.</RoutePlaceholder>}
        />
        <Route
          path="library/*"
          element={<RoutePlaceholder headingId="library-heading" title="Library">Library content will appear here.</RoutePlaceholder>}
        />
        <Route
          path="history"
          element={<RoutePlaceholder headingId="history-heading" title="Play History">Play history will appear here.</RoutePlaceholder>}
        />
        <Route
          path="system"
          element={<RoutePlaceholder headingId="system-heading" title="System">System details will appear here.</RoutePlaceholder>}
        />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
