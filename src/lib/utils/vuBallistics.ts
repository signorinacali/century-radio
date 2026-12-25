export const VU_REST_ANGLE_DEG = -42; // -42 deg (quiet) to +38 deg (peak)
export const VU_ANGLE_SPAN_DEG = 80;
export const VU_NEEDLE_DEADBAND_DEG = 0.1;
export const VU_ATTACK_COEFF = 0.35;
export const VU_DECAY_COEFF = 0.08;

export interface TransformTarget {
	setAttribute(name: string, value: string): void;
}

export interface VuNeedleController {
	readonly lastRenderedAngle: number;
	update(rms: number, target: TransformTarget | null | undefined): boolean;
	reset(target: TransformTarget | null | undefined): boolean;
}

/**
 * Creates a stateful VU needle controller with asymmetric attack/decay ballistics
 * and an epsilon deadband so SVG transform writes are skipped when needle motion
 * is imperceptible.
 */
export function createVuNeedleController(deadbandDeg = VU_NEEDLE_DEADBAND_DEG): VuNeedleController {
	let smoothed = 0;
	let lastRenderedAngle = VU_REST_ANGLE_DEG;

	const writeTransform = (angle: number, target: TransformTarget | null | undefined): boolean => {
		if (!target) return false;
		lastRenderedAngle = angle;
		target.setAttribute('transform', `rotate(${angle} 90 88)`);
		return true;
	};

	return {
		get lastRenderedAngle() {
			return lastRenderedAngle;
		},

		update(rms: number, target: TransformTarget | null | undefined): boolean {
			const coeff = rms > smoothed ? VU_ATTACK_COEFF : VU_DECAY_COEFF;
			smoothed += (rms - smoothed) * coeff;
			const nextAngle = VU_REST_ANGLE_DEG + Math.min(1, smoothed) * VU_ANGLE_SPAN_DEG;
			if (Math.abs(nextAngle - lastRenderedAngle) < deadbandDeg) {
				return false;
			}
			return writeTransform(nextAngle, target);
		},

		reset(target: TransformTarget | null | undefined): boolean {
			smoothed = 0;
			if (lastRenderedAngle === VU_REST_ANGLE_DEG) {
				return false;
			}
			return writeTransform(VU_REST_ANGLE_DEG, target);
		}
	};
}
