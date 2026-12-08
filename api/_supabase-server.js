/* global process */

// api/_supabase-server.js
// Cliente Supabase para uso server-side (relatórios e preferências).
// Usa as mesmas credenciais anon que o front já usa (app single-user).

import { createClient } from '@supabase/supabase-js';

let cached = null;

export function getSupabase() {
    if (cached) return cached;
    const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const key = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
    if (!url || !key) {
        throw new Error('Supabase não configurado no servidor (SUPABASE_URL / SUPABASE_ANON_KEY).');
    }
    cached = createClient(url, key, { auth: { persistSession: false } });
    return cached;
}
