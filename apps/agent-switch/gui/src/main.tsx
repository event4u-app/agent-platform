import React from "react";
import { createRoot } from "react-dom/client";
import RedesignApp from "./redesign/RedesignApp.js";
import "./index.css";
import { applyTheme, getTheme } from "./theme.js";

// Apply the saved theme before first paint so there is no flash. The
// launch-at-login default follows the start-up claim (redesign/engines/startup.ts).
applyTheme(getTheme());

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RedesignApp />
  </React.StrictMode>,
);
