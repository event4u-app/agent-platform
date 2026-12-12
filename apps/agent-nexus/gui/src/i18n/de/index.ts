import type { en } from "../en/index.js";
import { common } from "./common.js";
import { shell } from "./shell.js";
import { ui } from "./ui.js";
import { format } from "./format.js";
import { overview } from "./overview.js";
import { accounts } from "./accounts.js";
import { sessions } from "./sessions.js";
import { tools } from "./tools.js";
import { settings } from "./settings.js";
import { tray } from "./tray.js";
import { engines } from "./engines.js";
import { vm } from "./vm.js";
import { pet } from "./pet.js";
import { dialogs } from "./dialogs.js";
import { swarm } from "./swarm.js";
import { capacity } from "./capacity.js";
import { ship } from "./ship.js";
import { worktrees } from "./worktrees.js";
import { space } from "./space.js";
import { environments } from "./environments.js";
import { envcard } from "./envcard.js";
import { approvals } from "./approvals.js";
import { order } from "./order.js";
import { needs } from "./needs.js";
import { files } from "./files.js";
import { projects } from "./projects.js";
import { clips } from "./clips.js";
import { changes } from "./changes.js";
import { clearctx } from "./clearctx.js";
import { conversation } from "./conversation.js";
import { voice } from "./voice.js";
import { agentSeat } from "./agentSeat.js";
import { crowd } from "./crowd.js";
import { arena } from "./arena.js";
import { council } from "./council.js";
import { imageEditor } from "./imageEditor.js";
import { firstrun } from "./firstrun.js";
import { loginMail } from "./loginMail.js";
import { limits } from "./limits.js";
import { runs } from "./runs.js";
import { frame } from "./frame.js";
import { panels } from "./panels.js";
import { mcpView } from "./mcpView.js";
import { transcript } from "./transcript.js";
import { markdown } from "./markdown.js";
import { prConfirm } from "./prConfirm.js";
import { seatSlots } from "./seatSlots.js";
import { fixture } from "./fixture.js";
import { review } from "./review.js";
import { resume } from "./resume.js";
import { palette } from "./palette.js";
import { actions } from "./actions.js";
import { pages } from "./pages.js";
import { kit } from "./kit.js";
import { menus } from "./menus.js";
import { scene } from "./scene.js";
import { webSeat } from "./webSeat.js";
import { overlays } from "./overlays.js";
import { changesView } from "./changesView.js";
import { chatPane } from "./chatPane.js";
import { workbench } from "./workbench.js";
import { sessionList } from "./sessionList.js";
import { v3window } from "./v3window.js";
import { live } from "./live.js";
import { v3tray } from "./v3tray.js";
import { v3app } from "./v3app.js";

/** All German namespaces, merged; typed so a missing or extra key fails tsc. */
export const de: { readonly [K in keyof typeof en]: string } = {
  ...common,
  ...shell,
  ...ui,
  ...format,
  ...overview,
  ...accounts,
  ...sessions,
  ...tools,
  ...settings,
  ...tray,
  ...engines,
  ...vm,
  ...pet,
  ...dialogs,
  ...swarm,
  ...capacity,
  ...ship,
  ...worktrees,
  ...space,
  ...environments,
  ...envcard,
  ...approvals,
  ...order,
  ...needs,
  ...files,
  ...projects,
  ...clips,
  ...changes,
  ...clearctx,
  ...conversation,
  ...voice,
  ...agentSeat,
  ...crowd,
  ...arena,
  ...council,
  ...imageEditor,
  ...firstrun,
  ...loginMail,
  ...limits,
  ...runs,
  ...frame,
  ...panels,
  ...mcpView,
  ...transcript,
  ...markdown,
  ...prConfirm,
  ...seatSlots,
  ...fixture,
  ...review,
  ...resume,
  ...palette,
  ...actions,
  ...pages,
  ...kit,
  ...menus,
  ...scene,
  ...webSeat,
  ...overlays,
  ...changesView,
  ...chatPane,
  ...workbench,
  ...sessionList,
  ...v3window,
  ...live,
  ...v3tray,
  ...v3app,
};
