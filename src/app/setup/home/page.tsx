import SmartHome from '@/components/onboarding/SmartHome';

export const metadata = { title: 'مساحة عملك | DRVOERP' };

// Protected by the existing /setup layout (admin + public salon registration).
// All data is read through authenticated tenant-scoped APIs.
export default function SmartHomePage() {
  return <SmartHome />;
}
