#!/usr/bin/env python3
"""Measure native PoC release launches and full process-tree resources, never a provider."""
import argparse
import csv
import json
import math
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parent.parent
BINARY = ROOT / 'apps/desktop/target/release/wivyn-desktop'


def command(*args):
    return subprocess.check_output(args, text=True).strip()


def process_tree(pid):
    rows = {}
    for line in command('ps', '-axo', 'pid=,ppid=,rss=,time=,comm=').splitlines():
        fields = line.split(None, 4)
        if len(fields) == 5:
            process, parent, rss, cpu, name = fields
            days, separator, clock = cpu.partition('-')
            parts = (clock if separator else cpu).split(':')
            seconds = sum(float(value) * 60 ** index for index, value in enumerate(reversed(parts)))
            if separator:
                seconds += float(days) * 86_400
            rows[int(process)] = (int(parent), int(rss), seconds, name)
    family = {pid}
    while True:
        new = {p for p, row in rows.items() if row[0] in family}
        if new <= family:
            break
        family |= new
    return {p: rows[p] for p in family if p in rows}


def run_sample(output, label, duration, fixture=0, scroll=False, idle=False):
    node = shutil.which('node')
    if node is None:
        raise RuntimeError('A trusted Node executable must be available in PATH')
    node = str(Path(node).resolve())
    with tempfile.TemporaryDirectory(prefix='wivyn-native-bench-') as data:
        metrics = Path(data) / 'metrics.csv'
        env = {'PATH': os.environ['PATH'], 'HOME': os.environ['HOME'],
               'WIVYN_POC_NODE': node,
               'WIVYN_POC_DATA': data, 'WIVYN_POC_METRICS': str(metrics),
               'WIVYN_POC_FIXTURE': str(fixture), 'WIVYN_POC_SCROLL': str(int(scroll)),
               'WIVYN_POC_EXIT_AFTER_MS': str(int(duration * 1000))}
        with (output / f'{label}.stderr.log').open('w') as stderr:
            started = time.perf_counter()
            process = subprocess.Popen([str(BINARY)], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=stderr)
            previous = None
            seen = set()
            observed_node_children = set()
            validated = False
            try:
                with (output / 'measurements.csv').open('a', newline='') as stream:
                    writer = csv.writer(stream)
                    while process.poll() is None:
                        now = time.perf_counter()
                        tree = process_tree(process.pid)
                        seen |= tree.keys()
                        observed_node_children |= {pid for pid, row in tree.items()
                                                   if row[0] == process.pid and Path(row[3]).resolve() == Path(node)}
                        if tree:
                            rss = sum(row[1] for row in tree.values())
                            cpu = sum(row[2] for row in tree.values())
                            delta = '' if previous is None or set(tree) != previous[2] else 100 * (cpu - previous[1]) / (now - previous[0])
                            writer.writerow([label, 'combined_rss_kib', now - started, rss, len(tree)])
                            writer.writerow([label, 'combined_cpu_interval_percent', now - started, delta, len(tree)])
                            previous = (now, cpu, set(tree))
                        if now - started > duration + 15:
                            process.kill()
                            process.wait()
                            raise RuntimeError(f'{label}: native quit timed out; forced kill invalidates sample')
                        time.sleep(1 if idle else 0.1)
                    elapsed = time.perf_counter() - started
                    writer.writerow([label, 'exit_code', elapsed, process.returncode, 0])
                    if process.returncode != 0:
                        raise RuntimeError(f'{label}: exit {process.returncode}')
                    if elapsed < duration - 0.25:
                        raise RuntimeError(f'{label}: exited after {elapsed:.3f}s before required {duration:.3f}s; early quit invalidates sample')
                    if not metrics.exists():
                        raise RuntimeError(f'{label}: no native frame observed')
                    native_metrics = {}
                    for line in metrics.read_text().splitlines():
                        name, value = line.split(',')
                        numeric = float(value)
                        if not math.isfinite(numeric) or numeric < 0:
                            raise RuntimeError(f'{label}: invalid numeric metric {name}')
                        native_metrics.setdefault(name, []).append(numeric)
                        writer.writerow([label, name, '', value, ''])
                    if len(native_metrics.get('launch_to_next_frame_proxy_ms', [])) != 1:
                        raise RuntimeError(f'{label}: missing or repeated native startup frame')
                    if len(native_metrics.get('engine_ready_ms', [])) != 1:
                        raise RuntimeError(f'{label}: validated Engine health and conversation snapshot were not observed')
                    owned = native_metrics.get('owned_engine_pid', [])
                    if len(owned) != 1 or not owned[0].is_integer() or int(owned[0]) not in observed_node_children:
                        raise RuntimeError(f'{label}: expected owned Node child was not sampled')
                    if native_metrics.get('engine_disconnected'):
                        raise RuntimeError(f'{label}: Engine disconnected during the sample')
                    if scroll and len(native_metrics.get(f'scroll_{fixture}_frame_interval_proxy_ms', [])) != 599:
                        raise RuntimeError(f'{label}: synthetic scroll probe did not complete 600 callbacks')
                    validated = True
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=3)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait(timeout=3)
                if metrics.exists():
                    shutil.copyfile(metrics, output / f'{label}.native-metrics.csv')
                deadline = time.monotonic() + 7
                while True:
                    alive = {p for p in seen if subprocess.run(['kill', '-0', str(p)], stderr=subprocess.DEVNULL).returncode == 0}
                    if not alive:
                        break
                    if time.monotonic() >= deadline:
                        raise RuntimeError(f'{label}: leaked observed processes {sorted(alive)}')
                    time.sleep(0.1)
                with (output / 'measurements.csv').open('a', newline='') as stream:
                    csv.writer(stream).writerow([label, 'sample_valid', '', int(validated), ''])



def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--mode', choices=['launch', 'scroll', 'idle', 'soak'], required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    system = {'utc': command('date', '-u', '+%Y-%m-%dT%H:%M:%SZ'), 'os': command('sw_vers'),
              'architecture': platform.machine(), 'cpu': command('sysctl', '-n', 'machdep.cpu.brand_string'),
              'cores': command('sysctl', '-n', 'hw.ncpu'), 'ram_bytes': command('sysctl', '-n', 'hw.memsize'),
              'power': command('pmset', '-g', 'batt'), 'load': command('uptime'),
              'rust': command('rustc', '--version'), 'node': command('node', '--version'),
              'pnpm': command('pnpm', '--version'), 'profile': 'release',
              'binary_sha256': command('shasum', '-a', '256', str(BINARY)).split()[0],
              'gpui_revision': 'c403bc6af644cd0ab60c90045ac6dc3436218809',
              'baseline': 'No prior native app at main 3ae2720; no speedup comparison',
              'cpu_formula': '100 * delta(sum ps TIME CPU seconds) / delta wall seconds; one core=100%; omit intervals when observed process membership changes; ps TIME has limited precision',
              'idle_window': 'idle mode samples 360 seconds; only elapsed>=300 seconds is stabilized after five minutes, leaving approximately one minute of stabilized observations per repeat',
              'rss_formula': 'sum ps RSS KiB over recursively discovered native host and descendants; shared pages counted repeatedly',
              'excluded': 'OS window server, GPU driver and shared services; PSS unavailable',
              'launch_metric': 'process entry Instant to on_next_frame callback; warm filesystem caches, excludes exec overhead and physical input/display completion',
              'engine_ready_metric': 'process entry Instant until GUI observes validated Health and conversation Snapshot; 100ms polling adds observation delay; this is IPC readiness, not configured model readiness',
              'sample_gate': 'use only runs with sample_valid=1; require one native startup frame, validated Engine health plus snapshot, expected owned direct Node child sampled, no observed disconnect, zero native exit code, no leaked observed process, wall duration at least requested duration minus 0.25s scheduling tolerance; scroll samples require all 599 interval values',
              'scroll_metric': '600 forced uniform-list scroll render callbacks; interval proxy includes pacing, not GPU completion or real scroll event latency'}
    (output / 'platform.json').write_text(json.dumps(system, indent=2) + '\n')
    if not (output / 'measurements.csv').exists():
        (output / 'measurements.csv').write_text('run,metric,elapsed_s,value,process_count\n')
    if args.mode == 'launch':
        for index in range(20):
            run_sample(output, f'launch-{index + 1:02}', 3)
    elif args.mode == 'scroll':
        for count in [1000, 10000]:
            for index in range(3):
                run_sample(output, f'scroll-{count}-{index + 1}', 20, count, True)
    elif args.mode == 'idle':
        for index in range(3):
            run_sample(output, f'idle-{index + 1}', 360, idle=True)
    else:
        run_sample(output, 'soak-30min', 1800, 10000, idle=True)


if __name__ == '__main__':
    main()
