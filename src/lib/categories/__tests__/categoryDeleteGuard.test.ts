import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', () => ({ sql: { Int: 'Int', UniqueIdentifier: 'UniqueIdentifier' } }));

const { findCategoryReferences, categoryInUseMessage } = await import('../categoryDeleteGuard');

function fakeRequest(results: Record<string, number>, fkTables: { tableName: string; columnName: string }[]) {
  const queries: string[] = [];
  const make = () => {
    const req = {
      input: () => req,
      query: async (text: string) => {
        queries.push(text);
        if (text.includes('sys.foreign_keys')) return { recordset: fkTables };
        const key = Object.keys(results).find(k => text.includes(k));
        return { recordset: [{ n: key ? results[key] : 0 }] };
      },
    };
    return req;
  };
  return { make, queries };
}

describe('category delete guard (#607)', () => {
  it('counts services/products and every FK that references TblCat (e.g. employees)', async () => {
    const fake = fakeRequest({ '[dbo].[TblPro]': 3, '[dbo].[TblEmp]': 2 }, [{ tableName: '[dbo].[TblEmp]', columnName: '[CatID]' }]);
    const refs = await findCategoryReferences(fake.make as never, 12, '00000000-0000-0000-0000-000000000000');
    expect(refs).toEqual([{ table: 'TblPro', column: 'CatID', count: 3 }, { table: 'TblEmp', column: 'CatID', count: 2 }]);
    expect(fake.queries.every(q => !/\b(UPDATE|DELETE|INSERT)\b/i.test(q))).toBe(true);
    expect(categoryInUseMessage(refs)).toBe('التصنيف ده مربوط بـ 5 عنصر (3 خدمة أو منتج، 2 موظف). انقلهم لتصنيف تاني الأول، وبعدين امسحه.');
  });

  it('returns nothing for an empty category', async () => {
    const fake = fakeRequest({}, [{ tableName: '[dbo].[TblEmp]', columnName: '[CatID]' }]);
    expect(await findCategoryReferences(fake.make as never, 99, '00000000-0000-0000-0000-000000000000')).toEqual([]);
  });

  it('the DELETE route never unlinks or deletes related rows and requires the services page permission', () => {
    const route = readFileSync('src/app/api/services/categories/[id]/route.ts', 'utf8');
    const del = route.slice(route.indexOf('export async function DELETE'));
    expect(del).toContain("requirePageAccess('/admin/services')");
    expect(del).toContain('findCategoryReferences');
    expect(del).toContain('status: 409');
    expect(del).not.toMatch(/UPDATE \[dbo\]\.\[TblPro\]/);
    expect(del).not.toMatch(/TblEmp/);
    expect(del.match(/DELETE FROM/g)).toHaveLength(1);
  });
});
