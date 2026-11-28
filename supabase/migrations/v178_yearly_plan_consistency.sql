-- Yearly plan consistency (applied live 2026-11-28). Prices stay as configured.
-- questionBankAI teacher yearly limit 100 -> 600 (12 x monthly 50).
-- googleForms teacher yearly price 50 -> 500 (10 x monthly 50, same convention as questionBankAI).
UPDATE locked_sections_config SET teacher_yearly_limit = 600, updated_at = now() WHERE section_key = 'questionBankAI';
UPDATE locked_sections_config SET teacher_yearly_price = 500, updated_at = now() WHERE section_key = 'googleForms';
