/** two small drawings for the call controls. same weight as the type, nothing decorative */
export function MicIcon({ off }: { off?: boolean }) {
  return (
    <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" />
      {off ? <path class="slash" d="M4 4l16 16" /> : null}
    </svg>
  );
}
export function CamIcon({ off }: { off?: boolean }) {
  return (
    <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="6.5" width="12" height="11" rx="2.5" />
      <path d="M15 10.5l6-3v9l-6-3" />
      {off ? <path class="slash" d="M4 4l16 16" /> : null}
    </svg>
  );
}
const I = ({ d }: { d: string }) => (
  <svg class="ico" viewBox="0 0 24 24" aria-hidden="true">
    <path d={d} />
  </svg>
);
export const LibraryIcon = () => <I d="M4 5h4v14H4zM10 5h4v14h-4zM16.5 6l3.5 1-3 12-3.5-1z" />;
export const ScriptIcon = () => <I d="M6 3h9l4 4v14H6zM9 12h7M9 16h7M9 8h3" />;
export const ScissorsIcon = () => <I d="M8 8.5l12 8M8 15.5l12-8M8.5 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM8.5 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z" />;
export const PublishIcon = () => <I d="M12 15V4M8 8l4-4 4 4M5 14v5h14v-5" />;
export const StarIcon = () => <I d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.8z" />;
export const RetakeIcon = () => <I d="M4 12a8 8 0 1 0 2.5-5.8M4 4v4.5h4.5" />;
export const FactIcon = () => <I d="M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0zM9.6 9.5a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.2 1-1.2 1.9M12 16.6v.1" />;
export const CheckIcon = () => <I d="M3 12h3l2-6 4 12 3-9 2 3h4" />;
export const GearIcon = () => <I d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1.5-2-3.4-2.3.9a7 7 0 0 0-1.6-.9L14.7 4h-4l-.4 2.6a7 7 0 0 0-1.6.9L6.4 6.6l-2 3.4L6.4 12l-2 1.5 2 3.4 2.3-.9c.5.4 1 .7 1.6.9l.4 2.6h4l.4-2.6c.6-.2 1.1-.5 1.6-.9l2.3.9 2-3.4z" />;
export const PeopleIcon = () => <I d="M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5a6.5 6.5 0 0 1 3.5 5.5" />;
export const ChatIcon = () => <I d="M4 5h16v11H9l-5 4z" />;
export const PipIcon = () => <I d="M3 5h18v14H3zM12.5 12H18v4h-5.5z" />;
export const ScreenIcon = () => <I d="M3 5h18v11H3zM8 20h8M12 16v4" />;
export const LeaveIcon = () => <I d="M10 4H5v16h5M14 8l4 4-4 4M18 12H9" />;
export const SaveIcon = () => <I d="M12 4v11M7 11l5 5 5-5M5 20h14" />;
export const MenuIcon = () => <I d="M4 5h16v14H4zM9.5 5v14" />;
export const HelpIcon = () => <I d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.6 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.5-1.2 1-1.2 1.9M12 16.8v.2" />;
export const PlusIcon = () => <I d="M12 5v14M5 12h14" />;
export const ExpandIcon = () => <I d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />;
export const ShrinkIcon = () => <I d="M19 11h-6V5M13 11l7-7M5 13h6v6M11 13l-7 7" />;
export const CloseIcon = () => <I d="M6 6l12 12M18 6L6 18" />;
export const CloudIcon = () => <I d="M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.1 4.75 4.75 0 0 0 7 18.5zM12 15.5v-6M9.5 12l2.5-2.5 2.5 2.5" />;
export const TrashIcon = () => <I d="M4.5 6.5h15M9.5 6.5V4h5v2.5M6.5 6.5l1 13.5h9l1-13.5M10.5 10v6.5M13.5 10v6.5" />;
export const DeviceIcon = () => <I d="M6 3h12v18H6zM10.5 18h3M12 6.5v7M9.5 11l2.5 2.5 2.5-2.5" />;
