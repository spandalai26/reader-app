import React from "react";
import { createRoot } from "react-dom/client";

function App() {
  return (
    <main style={{ padding: "1rem", fontFamily: "system-ui, sans-serif" }}>
      <h1>Reader MVP</h1>
      <p>Phase 0 scaffold initialized.</p>
    </main>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<App />);
}
