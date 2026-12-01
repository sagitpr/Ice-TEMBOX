-- Migration: Add buzzer_muted column to devices for remote emergency buzzer silencing
ALTER TABLE public.devices ADD COLUMN IF NOT EXISTS buzzer_muted BOOLEAN DEFAULT false;
