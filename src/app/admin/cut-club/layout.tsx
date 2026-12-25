import CutClubSubNav from '@/components/cut-club/CutClubSubNav';

/** One roof for every CUT CLUB admin page: the section bar stays on top of each one. */
export default function CutClubAdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <CutClubSubNav />
      {children}
    </>
  );
}
