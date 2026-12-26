# Clinical trial simulator

**Live app: [clinical-trials.vercel.app](https://clinical-trials.vercel.app)**

A blinded, week-by-week replay and Monte Carlo forecast of the public CDISC pilot study (CDISCPILOT01), a Phase 2 trial of xanomeline in mild to moderate Alzheimer's disease.

At each of 141 weekly cutoffs the app uses only the data a trial team would have had by that date, and never the treatment assignments, to:

- **Summarise** enrollment, retention, adverse events and the pooled endpoints (Status).
- **Update priors** on recruitment, completion and adverse event rates by conjugate Bayesian updating. A blinded three-arm mixture likelihood is used for the treatment effect, placebo decline and within-arm spread (Priors vs. data).
- **Simulate the rest of the trial** many times. Each run covers latent randomisation, future patients, missing data with multiple imputation, and the final analysis. From these it reports the probability of success, power, the predicted effect estimate, readout timing and AE forecasts for each endpoint (Forecast).
- **Compare** effect priors and designs side by side (Compare).

The hosted app runs live forecasts of up to 500 simulated trials. Run it locally for more.

## Run locally

```bash
pip install numpy==2.2.6 pandas==2.3.1
python3 dashboard/serve.py        # then open http://localhost:8000
```

## Layout

| Path | Contents |
|---|---|
| `dashboard/` | The web app (plain JavaScript modules) and `serve.py`, the local server and forecast API |
| `src/` | Forecasting engines: ADAS-Cog (`forecast_engine.py`), CIBIC+ and NPI-X (`endpoint_engine.py`), multiple imputation and final analyses (`final_analysis.py`), conjugate updates (`forecast_priors.py`), and export scripts |
| `config/` | Priors, design settings and the endpoint registry |
| `derived/dashboard/` | Aggregate weekly exports shown by the app |
| `model_inputs/` | Trimmed model inputs for hosting: only the columns the engines read, with no treatment assignments |
| `api/forecast.py` | Vercel function serving live forecasts |
| `deploy/` | Build scripts for static and hosted versions |
| `tests/` | Unit tests |

## Data and blinding

The source data are the public CDISC pilot SDTM files. Raw files and full patient-level tables are not included in this repository. Everything the app displays is pooled across arms, and the model never reads treatment assignments; arms are assigned only to simulated patients.

This is an exploratory simulator, not a validated clinical decision tool.
