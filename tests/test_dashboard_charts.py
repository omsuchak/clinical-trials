import shutil
import subprocess
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(shutil.which("node"), "Node.js is required to test SVG rendering")
class DashboardChartTests(unittest.TestCase):
    def check_svg(self, script):
        result = subprocess.run(
            ["node", "--experimental-default-type=module", "--input-type=module", "-e", script],
            cwd=ROOT, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_month_ticks_are_unique_and_right_edge_tick_faces_inward(self):
        self.check_svg(r"""
            import assert from 'node:assert/strict';
            import { lineChart } from './dashboard/js/charts.js';
            const svg = lineChart({ series: [{ values: [0, 1, 2], color: 'blue' }],
                labels: ['Jul 12', 'Jul 12', 'Aug 12'] });
            assert.equal([...svg.matchAll(/>Jul 12<\/text>/g)].length, 1);
            assert.match(svg, /<text x="744" [^>]+ text-anchor="end">Aug 12<\/text>/);
        """)

    def test_annotations_stay_above_marks_at_both_plot_edges(self):
        self.check_svg("""
            import assert from 'node:assert/strict';
            import { densityPair, histogram, priorCurves, splitHistogram } from './dashboard/js/charts.js';
            const prior = { x: [-1, 0, 1], y: [1, 2, 1] };
            const hist = { edges: [-1, 0, 1], counts: [1, 2] };
            for (const [svg, label, anchor, plotTop] of [
                [densityPair({ prior, marker: 1, markerLabel: 'observed' }), 'observed', 'end', 32],
                [histogram({ hist, marker: -1, markerLabel: 'no difference' }), 'no difference', 'start', 34],
                [priorCurves({ curves: [{ c: prior, color: 'blue' }], marker: 1, markerLabel: 'no effect' }),
                    'no effect', 'end', 30],
                [splitHistogram({ values: [-1, 0, 1], flags: [false, false, true] }), 'no difference', 'start', 30],
            ]) {
                assert.match(svg, new RegExp('class="chart-annotation" x="[0-9.]+" y="14" text-anchor="' + anchor + '">' + label));
                assert.ok(svg.includes('y1="' + plotTop + '"'));
            }
        """)

    def test_absent_or_out_of_range_annotations_do_not_reserve_space(self):
        self.check_svg("""
            import assert from 'node:assert/strict';
            import { histogram, splitHistogram } from './dashboard/js/charts.js';
            assert.equal(histogram({ hist: null }), '');
            const hist = { edges: [1, 2], counts: [1] };
            const unmarked = histogram({ hist });
            assert.equal(histogram({ hist, marker: 0, markerLabel: 'no difference' }), unmarked);
            assert.match(unmarked, /viewBox="0 0 760 170"/);
            assert.equal(splitHistogram({ values: [null, NaN], flags: [true, false] }),
                '<svg class="chart" viewBox="0 0 520 190"></svg>');
        """)
