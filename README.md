# Smart Campus Energy Management System — Lab B-204 Dashboard

Interactive whole-lab energy management simulation built for **MSA University — Faculty of Engineering (CSE Graduation Project Part I)** by Omar Mohamed Abdelkarim Hassan (`235995`) and Yousef Hazem Hanafi Elsayed (`235359`), supervised by **Dr. Mona Farouk**.

## Architecture
- **Frontend (`public/`):** Tactile Smart Room Hub (`Outfit` + `Plus Jakarta Sans`) featuring a live circular Smart Climate thermostat dial, Lighting & Occupancy controls with 30 segmented seat pills, deep forest-teal Live Lab Demand donut breakdown, 15-Min Peak Forecast bar chart (`8.00 kW` cap), 2x2 NC Fail-Safe Circuit switch tiles, locked Critical IT Bus, and a slide-over Simulator drawer with 9 defense scenarios.
- **Database (`Supabase Postgres`):** Append-only `audit_logs`, `telemetry_snapshots` (enforcing `CHECK (frames_saved_to_disk = 0)` at the database level), and `manual_overrides` with Row-Level Security enabled on all public tables.
- **Serverless API (`api/`):** Vercel Node.js functions for environment config (`/api/config`) and NIST SP 800-228 RBAC demo authentication (`/api/auth`).
- **RAM-Only Vision:** Optional live webcam person counting runs locally inside browser memory via TensorFlow.js COCO-SSD — zero frames leave the device or touch storage.

## Demo Credentials
- **Manual HVAC Override (1-Hour Bounded RBAC):** `instructor` / `msa2026`

## Environment Variables (Vercel)
- `SUPABASE_URL`: Supabase project API URL
- `SUPABASE_PUBLISHABLE_KEY`: Supabase publishable API key
