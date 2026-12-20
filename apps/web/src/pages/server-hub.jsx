import { lazy } from "react";
import ServerLineIcon from "remixicon-react/ServerLineIcon";
import RadarLineIcon from "remixicon-react/RadarLineIcon";
import Database2LineIcon from "remixicon-react/Database2LineIcon";
import HeadphoneLineIcon from "remixicon-react/HeadphoneLineIcon";
import TerminalBoxLineIcon from "remixicon-react/TerminalBoxLineIcon";
import Tv2LineIcon from "remixicon-react/Tv2LineIcon";
import ClosedCaptioningLineIcon from "remixicon-react/ClosedCaptioningLineIcon";
import DeleteBin6LineIcon from "remixicon-react/DeleteBin6LineIcon";
import StackLineIcon from "remixicon-react/StackLineIcon";
import FileCopy2LineIcon from "remixicon-react/FileCopy2LineIcon";
import ArrowUpCircleLineIcon from "remixicon-react/ArrowUpCircleLineIcon";
import PageTabs, { readAuth, readNavAvailability } from "./components/general/PageTabs";

const ServerManagement = lazy(() => import("./server-management"));
const AutomationHealth = lazy(() => import("./automation-health"));
const Maintainerr = lazy(() => import("./maintainerr"));
const Audiobookshelf = lazy(() => import("./audiobookshelf"));
const OpsCopilot = lazy(() => import("./ops-copilot"));
const IncompleteSeasons = lazy(() => import("./incomplete-seasons"));
const SubtitleGap = lazy(() => import("./subtitle-gap"));
const CleanupRules = lazy(() => import("./cleanup-rules"));
const AutoCollections = lazy(() => import("./auto-collections"));
const LibraryTools = lazy(() => import("./library-tools"));

export default function ServerHub() {
  const { isAdmin } = readAuth();
  const tabs = [
    { id: "jobs", label: "Server Jobs", icon: ServerLineIcon, visible: isAdmin, render: () => <ServerManagement /> },
    { id: "ops-copilot", label: "Ops Copilot", icon: TerminalBoxLineIcon, visible: isAdmin, render: () => <OpsCopilot /> },
    { id: "incomplete-seasons", label: "Incomplete Seasons", icon: Tv2LineIcon, visible: isAdmin, render: () => <IncompleteSeasons /> },
    { id: "subtitle-gaps", label: "Subtitle Gaps", icon: ClosedCaptioningLineIcon, visible: isAdmin, render: () => <SubtitleGap /> },
    { id: "cleanup", label: "Cleanup", icon: DeleteBin6LineIcon, visible: isAdmin, render: () => <CleanupRules /> },
    { id: "collections", label: "Collections", icon: StackLineIcon, visible: isAdmin, render: () => <AutoCollections /> },
    { id: "duplicates", label: "Duplicates", icon: FileCopy2LineIcon, visible: isAdmin, render: () => <LibraryTools mode="duplicates" /> },
    { id: "upgrades", label: "Upgrades", icon: ArrowUpCircleLineIcon, visible: isAdmin, render: () => <LibraryTools mode="upgrades" /> },
    { id: "automation", label: "Automation Health", icon: RadarLineIcon, visible: readNavAvailability("jellyglance_automation_health_nav_available"), linkable: isAdmin, render: () => <AutomationHealth /> },
    { id: "maintainerr", label: "Maintainerr", icon: Database2LineIcon, visible: readNavAvailability("jellyglance_maintainerr_nav_available"), linkable: isAdmin, render: () => <Maintainerr /> },
    { id: "audiobooks", label: "Audiobooks", icon: HeadphoneLineIcon, visible: readNavAvailability("jellyglance_audiobookshelf_nav_available"), linkable: isAdmin, render: () => <Audiobookshelf /> },
  ];
  return <PageTabs title="Server" tabs={tabs} />;
}
