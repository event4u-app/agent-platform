// The environment views both windows show (roadmap road-to-an-environment-every-tree-can-start
// 11.1, D15): Agent Environment's own window imports them, Agent Nexus's window
// phase consumes them. Pure components: data in through props (the CLI's --json
// shapes), actions out through callbacks. No window, store or CLI is reached from here.
export * from "./contract.js";
export * from "./lifetime.js";
export { leftText, sourceText, stateText, tierText } from "./format.js";
export { setEnvironmentUiLanguage, getLang as environmentUiLanguage, LANGUAGES as ENVIRONMENT_UI_LANGUAGES } from "./i18n/index.js";
export { EnvironmentCard, type EnvironmentCardProps } from "./components/EnvironmentCard.js";
export { CollisionLines, type CollisionLinesProps } from "./components/CollisionLines.js";
export { LifetimePicker, type LifetimePickerProps } from "./components/LifetimePicker.js";
export { Overview, type OverviewProps } from "./components/Overview.js";
export { SettingsPage, type SettingsPageProps } from "./components/SettingsPage.js";
export { StartDialog, type StartDialogProps, type StartRequest, type StartMachine } from "./components/StartDialog.js";
export { MachinesPage, type MachinesPageProps, type AddMachineRequest } from "./components/MachinesPage.js";
export { RunningEditor, type RunningEditorProps } from "./components/RunningEditor.js";
export { StateBadge } from "./components/StateBadge.js";
export { Statements, failingChecks, repositoryText, shortHead, type StatementsProps } from "./components/Statements.js";
export { ShareCredentialPanel, type ShareCredentialPanelProps } from "./components/ShareCredentialPanel.js";
