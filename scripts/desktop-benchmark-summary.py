#!/usr/bin/env python3
"""Summarize validated desktop measurements without inferring physical latency."""
import argparse
import csv
import json
import math
from pathlib import Path


def distribution(values):
    ordered = sorted(values)
    if not ordered:
        return {'count': 0}
    return {'count': len(ordered), 'min': ordered[0], 'max': ordered[-1],
            'p50': ordered[math.ceil(len(ordered) * .50) - 1],
            'p95': ordered[math.ceil(len(ordered) * .95) - 1]}


def summarize(directory):
    with (directory / 'measurements.csv').open(newline='') as stream:
        rows = list(csv.DictReader(stream))
    gates = {}
    for row in rows:
        if row['metric'] == 'sample_valid':
            gates.setdefault(row['run'], []).append(row['value'])
    observed = {row['run'] for row in rows}
    valid = {run for run, values in gates.items() if values == ['1']}
    metrics = {}
    runs = {}
    soak_points = []
    rejected_cpu_intervals = 0
    for row in rows:
        run, metric = row['run'], row['metric']
        if run not in valid or metric in {'sample_valid', 'exit_code', 'owned_engine_pid'}:
            continue
        if not row['value']:
            continue
        value = float(row['value'])
        if not math.isfinite(value):
            raise ValueError(f'{directory}: nonfinite {metric}')
        if metric.startswith('combined_'):
            if int(row['process_count']) < 2:
                continue
            elapsed = float(row['elapsed_s'])
            if (run.startswith('idle-') or run.startswith('soak-')) and elapsed < 300:
                continue
            if metric == 'combined_cpu_interval_percent' and value < 0:
                rejected_cpu_intervals += 1
                continue
            if run.startswith('soak-') and metric == 'combined_rss_kib':
                soak_points.append((elapsed, value))
        metrics.setdefault(metric, []).append(value)
        runs.setdefault(run, {}).setdefault(metric, []).append(value)
    result = {'directory': str(directory), 'valid_runs': sorted(valid),
              'invalid_or_incomplete_runs': sorted(observed - valid),
              'rejected_negative_cpu_intervals': rejected_cpu_intervals,
              'metrics': {key: distribution(values) for key, values in metrics.items()},
              'per_run': {run: {key: distribution(values) for key, values in metrics.items()}
                          for run, metrics in runs.items()}}
    if len(soak_points) > 1:
        mean_time = sum(point[0] for point in soak_points) / len(soak_points)
        mean_rss = sum(point[1] for point in soak_points) / len(soak_points)
        variance = sum((point[0] - mean_time) ** 2 for point in soak_points)
        slope = sum((t - mean_time) * (rss - mean_rss) for t, rss in soak_points) / variance
        result['soak_rss_trend'] = {'count': len(soak_points),
                                    'least_squares_kib_per_minute': slope * 60,
                                    'first_to_last_kib': soak_points[-1][1] - soak_points[0][1],
                                    'elapsed_minutes': (soak_points[-1][0] - soak_points[0][0]) / 60}
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('directories', nargs='+', type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    result = {'method': 'Nearest-rank percentiles over raw valid samples; each run requires exactly one sample_valid=1. Resource values require at least two processes. Idle and soak resources use elapsed>=300s. CPU is the ps TIME interval estimate; negative CPU deltas are excluded and counted. RSS sums shared pages repeatedly. Startup and scroll callbacks are proxies, not physical latency. No baseline comparison.',
              'datasets': [summarize(path) for path in args.directories]}
    args.output.write_text(json.dumps(result, indent=2) + '\n')


if __name__ == '__main__':
    main()
