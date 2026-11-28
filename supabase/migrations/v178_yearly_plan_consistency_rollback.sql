-- Rollback for v178: restore the previous values.
UPDATE locked_sections_config SET teacher_yearly_limit = 100, updated_at = now() WHERE section_key = 'questionBankAI';
UPDATE locked_sections_config SET teacher_yearly_price = 50, updated_at = now() WHERE section_key = 'googleForms';
