import { Route, Routes } from "react-router";

import { Button } from "../components/Control";

function FoundationPage() {
  return (
    <main className="app-main" id="main-content">
      <section className="list-section" aria-labelledby="welcome-heading">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Web client foundation</p>
            <h1 id="welcome-heading">CastDock</h1>
          </div>
          <div className="artwork-placeholder" aria-hidden="true">⌁</div>
        </div>
        <p className="secondary-text">
          The responsive listening experience is being prepared.
        </p>
        <Button disabled>Sync library</Button>
      </section>
    </main>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="*" element={<FoundationPage />} />
    </Routes>
  );
}
