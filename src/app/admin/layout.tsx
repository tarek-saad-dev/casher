export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="box-border flex h-full min-h-0 min-w-0 flex-col p-3 md:p-6">
      {children}
    </div>
  );
}
