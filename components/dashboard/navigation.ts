import { Activity, Images, CalendarDays, CalendarRange, CircleCheck, Clock3, FilePenLine, History, KeyRound, Link2, MessageCircle, Send, Settings2, ShieldCheck } from "lucide-react";

export const workspaceNavigation = [
  { label: "Workspace", links: [
    { label: "Create post", url: "/dashboard/create-post", icon: Send },
    { label: "Media library", url: "/dashboard/media", icon: Images },
    { label: "WhatsApp (OpenWA)", url: "/dashboard/whatsapp", icon: MessageCircle },
  ] },
  { label: "Publishing", links: [
    { label: "Scheduled posts", url: "/dashboard/scheduled", icon: CalendarRange },
    { label: "Calendar", url: "/dashboard/calendar", icon: CalendarDays },
    { label: "Post queue", url: "/dashboard/queue", icon: Clock3 },
    { label: "Published posts", url: "/dashboard/published", icon: CircleCheck },
    { label: "Drafts", url: "/dashboard/drafts", icon: FilePenLine },
    { label: "Approvals", url: "/dashboard/approvals", icon: ShieldCheck },
    { label: "History", url: "/dashboard/history", icon: History },
  ] },
  { label: "Manage", links: [
    { label: "Social accounts", url: "/dashboard/accounts", icon: Link2 },
    { label: "Automation", url: "/dashboard/automation", icon: Activity },
    { label: "Settings", url: "/dashboard/profile", icon: Settings2 },
    { label: "Security & Data", url: "/dashboard/security", icon: KeyRound },
  ] },
];

export const workspaceLinks = workspaceNavigation.flatMap((section) => section.links);




