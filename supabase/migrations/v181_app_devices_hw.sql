-- v181: real hardware info reported by the app (the WebView user agent hides or garbles it).
ALTER TABLE public.app_devices ADD COLUMN IF NOT EXISTS manufacturer TEXT;
ALTER TABLE public.app_devices ADD COLUMN IF NOT EXISTS sdk_int INTEGER;
