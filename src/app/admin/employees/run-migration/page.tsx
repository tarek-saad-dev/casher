'use client';

import { useState } from 'react';

export default function RunMigrationPage() {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<any>(null);

  const runMigration = async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/admin/employees/migration', {
        method: 'POST',
      });
      const data = await response.json();
      setResult(data);
    } catch (error) {
      setResult({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-3 sm:p-6 max-w-2xl mx-auto" dir="rtl">
      <h1 className="text-2xl font-bold mb-6">تشغيل Migration للموظفين</h1>
      
      <div className="bg-warning-soft border border-warning/30 rounded-lg p-4 mb-6">
        <p className="text-sm text-warning">
          هذه الصفحة لإصلاح مشكلة الأعمدة المفقودة في جدول الموظفين.
          اضغط على الزر أدناه لتشغيل الـ migration.
        </p>
      </div>

      <button
        onClick={runMigration}
        disabled={loading}
        className="bg-info text-info-foreground px-6 py-3 rounded-lg hover:bg-info/90 disabled:opacity-50"
      >
        {loading ? 'جاري التشغيل...' : 'تشغيل Migration'}
      </button>

      {result && (
        <div className={`mt-6 p-4 rounded-lg ${
          result.success ? 'bg-success-soft border border-success/30' : 'bg-destructive-soft border border-destructive/30'
        }`}>
          <h3 className="font-bold mb-2">
            {result.success ? '✅ نجح' : '❌ فشل'}
          </h3>
          <pre className="text-sm whitespace-pre-wrap">
            {JSON.stringify(result, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
