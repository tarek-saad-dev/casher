'use client';

import { CheckCircle2 } from 'lucide-react';
import { useId } from 'react';
import { Input } from '@/components/ui/input';
import {
  CUSTOMER_SOURCE_OPTIONS,
  type CustomerSource,
} from '@/lib/customerSource';

interface CustomerSourceFieldsProps {
  cameFrom: string | null;
  cameFromDetails: string;
  referralCode: string;
  errors?: Record<string, string>;
  onChange: (payload: {
    cameFrom: CustomerSource | null;
    cameFromDetails: string;
    referralCode: string;
  }) => void;
}

export default function CustomerSourceFields({
  cameFrom,
  cameFromDetails,
  referralCode,
  errors = {},
  onChange,
}: CustomerSourceFieldsProps) {
  const id = useId();
  function handleSelect(value: CustomerSource) {
    // Clear irrelevant detail fields when switching source
    onChange({
      cameFrom: value,
      cameFromDetails: value === 'word_of_mouth' ? cameFromDetails : '',
      referralCode: value === 'referral_code' ? referralCode : '',
    });
  }

  return (
    <div className="space-y-4" dir="rtl">
      <div className="space-y-2">
        <p id={`${id}-source-label`} className="text-sm font-medium flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-primary" />
          عرفنا منين؟
        </p>

        <div role="group" aria-labelledby={`${id}-source-label`} aria-describedby={errors.cameFrom ? `${id}-source-error` : undefined} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {CUSTOMER_SOURCE_OPTIONS.map((option) => {
            const selected = cameFrom === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={selected}
                onClick={() => handleSelect(option.value)}
                className={`
                  relative flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-center text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring
                  ${
                    selected
                      ? 'border-primary bg-primary-soft text-primary'
                      : 'border-border bg-card text-foreground hover:bg-muted'
                  }
                `}
              >
                {selected && (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-primary" />
                )}
                <span className="break-words">{option.label}</span>
              </button>
            );
          })}
        </div>

        {errors.cameFrom && (
          <p id={`${id}-source-error`} role="alert" className="text-xs text-destructive">{errors.cameFrom}</p>
        )}
      </div>

      {/* word_of_mouth details */}
      {cameFrom === 'word_of_mouth' && (
        <div className="space-y-1.5">
          <label htmlFor={`${id}-cameFromDetails`} className="text-sm font-medium">مين اللي قاله عنّا؟</label>
          <Input
            id={`${id}-cameFromDetails`}
            aria-invalid={!!errors.cameFromDetails}
            aria-describedby={errors.cameFromDetails ? `${id}-cameFromDetails-error` : undefined}
            placeholder="اكتب اسم الشخص اللي رشّح العميل"
            className="min-h-11"
            value={cameFromDetails}
            onChange={(e) =>
              onChange({
                cameFrom,
                cameFromDetails: e.target.value,
                referralCode: '',
              })
            }
          />
          {errors.cameFromDetails && (
            <p id={`${id}-cameFromDetails-error`} role="alert" className="text-xs text-destructive">{errors.cameFromDetails}</p>
          )}
        </div>
      )}

      {/* referral_code details */}
      {cameFrom === 'referral_code' && (
        <div className="space-y-1.5">
          <label htmlFor={`${id}-referralCode`} className="text-sm font-medium">كود الإحالة</label>
          <Input
            id={`${id}-referralCode`}
            aria-invalid={!!errors.referralCode}
            aria-describedby={errors.referralCode ? `${id}-referralCode-error` : undefined}
            placeholder="اكتب كود الإحالة"
            value={referralCode}
            onChange={(e) =>
              onChange({
                cameFrom,
                cameFromDetails: '',
                referralCode: e.target.value,
              })
            }
            dir="ltr"
            className="min-h-11 text-left"
          />
          {errors.referralCode && (
            <p id={`${id}-referralCode-error`} role="alert" className="text-xs text-destructive">{errors.referralCode}</p>
          )}
        </div>
      )}
    </div>
  );
}
