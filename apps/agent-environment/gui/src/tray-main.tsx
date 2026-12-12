import React from "react";
import { createRoot } from "react-dom/client";
import { TrayApp } from "./TrayApp.js";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <TrayApp />
  </React.StrictMode>,
);
