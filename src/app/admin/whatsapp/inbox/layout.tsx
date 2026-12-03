/**
 * Full-bleed Inbox shell inside responsive admin padding.
 * Parent `<main>` is overflow-locked for this route (AuthenticatedAppShell).
 * Responsive negative margins cancel the admin padding so height = main viewport.
 */
export default function WhatsAppInboxLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="-m-3 flex h-[calc(100%+1.5rem)] max-h-[calc(100%+1.5rem)] md:-m-6 md:h-[calc(100%+3rem)] md:max-h-[calc(100%+3rem)] min-h-0 flex-1 flex-col overflow-hidden">
      {children}
    </div>
  );
}
