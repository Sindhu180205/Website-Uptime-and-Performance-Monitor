# CloudPulse – Website Uptime & Performance Monitor

A complete website uptime, real-time log replay, and performance monitoring platform built from the CloudPulse prototype.

## Features

- **Live Log Stream Dashboard**: Real-time uptime %, average & P95 response time, 5xx error rate, throughput, response time area chart, HTTP status doughnut chart, 3-region cloud server health (`AWS · Mumbai (ap-south-1)`, `Azure · Central India`, `GCP · asia-south1`), automated alerting, and filterable live request log.
- **Bulk Folder & Multi-File Log Upload**: Drag-and-drop or select an entire folder (`webkitdirectory`) or multiple Apache/Nginx/Kaggle web server access log files to parse, queue, replay, and analyze together.
- **Website Endpoint Monitors**: Add website URLs and run real HTTP/HTTPS uptime & latency checks when running with the included zero-dependency Python backend (`server.py`).
- **Incidents & SLA Tracking**: 99.9% SLA error-budget meter, alert history, acknowledgement workflow, and JSON/CSV report export.
- **Static + Local Server Ready**: Host the frontend statically on AWS S3, Azure Static Web Apps, or GitHub Pages, or run `python server.py` locally for live endpoint probing and persistent state.

## Quick Start (Local Full-Stack Mode)

```powershell
python server.py
```

Then open `http://localhost:8080` in your browser.

## Project Structure

- `index.html` — Multi-view CloudPulse web application shell
- `styles.css` — Responsive light/dark theme design system
- `app.js` — Monitoring engine, log parser, folder upload handler, charts, and UI controller
- `server.py` — Zero-dependency Python 3 HTTP server + live endpoint health check API
- `samples/` — Built-in Apache/Nginx sample access log files for testing
- `tests/` — Automated backend & log-parsing verification tests
