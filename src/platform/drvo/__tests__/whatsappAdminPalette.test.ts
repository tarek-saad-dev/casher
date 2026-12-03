import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const paths = [
  "src/app/admin/integrations/drvowa/page.tsx",
  "src/app/admin/integrations/whatsapp/page.tsx",
  "src/components/admin/DrvowaIntegrationCard.tsx",
  "src/components/admin/DrvowaOtpTest.tsx",
  "src/components/admin/whatsapp/AdminWhatsAppCampaignsPanel.tsx",
  "src/components/admin/whatsapp/AdminWhatsAppGroupsPanel.tsx",
  "src/components/admin/whatsapp/AdminWhatsAppInboxPage.tsx",
  "src/components/admin/whatsapp/AdminWhatsAppPage.tsx",
  "src/components/admin/whatsapp/AdminWhatsAppTemplatesPanel.tsx"
];

describe('WhatsApp admin semantic palette', () => {
  it('keeps migrated screens free of hardcoded legacy color classes', () => {
    for (const path of paths) {
      const source = readFileSync(join(process.cwd(), path), 'utf8');
      expect(source, path).not.toMatch(/(?:bg|text|border|ring|from|via|to|fill|stroke|placeholder|outline|shadow)-(?:slate|gray|zinc|neutral|stone|blue|cyan|teal|pink|rose|red|orange|amber|violet|purple|indigo|emerald|green|white|sky|yellow)(?:-\d+|\/\d+|\b)|(?:bg|text|border)-\[#[0-9a-f]{3,8}\]|rgba?\(/i);
    }
  });
  it('keeps conversation directions and operator states distinguishable', () => {
    const inbox = readFileSync(join(process.cwd(), paths[6]), 'utf8');
    expect(inbox).toContain('rounded-tr-none bg-primary-soft text-foreground');
    expect(inbox).toContain('rounded-tl-none bg-card text-foreground');
    expect(inbox).toContain("return 'bg-warning'");
    expect(inbox).toContain("return 'bg-success'");
    expect(inbox).toContain('bg-primary text-primary-foreground');
  });
});
