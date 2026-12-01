-- v208: payment-service fee (gateway fee charged to the student, on top of price).
-- A percentage fee may now also carry a fixed EGP amount: fee = base*value/100 + fixed_value.
ALTER TABLE public.fee_catalog ADD COLUMN IF NOT EXISTS fixed_value numeric(12,2) NOT NULL DEFAULT 0 CHECK (fixed_value >= 0);
ALTER TABLE public.order_fees  ADD COLUMN IF NOT EXISTS fixed_value numeric(12,2) NOT NULL DEFAULT 0;

-- OFF by default; the admin turns it on from the fees tab.
INSERT INTO public.fee_catalog (code, name_ar, name_en, description, fee_kind, value, fixed_value, is_active, sort_order)
VALUES ('payment_service', 'رسوم خدمة الدفع', 'Payment service fee',
        'رسوم بوابة الدفع يتحملها الطالب فوق السعر (نسبة + مبلغ ثابت)', 'percentage', 2.75, 3, false, 10)
ON CONFLICT (code) DO NOTHING;
