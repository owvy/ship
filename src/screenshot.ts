// Release screenshots: which page, at what size, saved where. Free of I/O;
// the browser part is in cli/screenshot.ts.

/** Screen sizes a release screenshot can be taken at, in CSS pixels. */
export const viewports = {
	desktop: { height: 900, width: 1440 },
	phone: { height: 844, width: 390 },
	tablet: { height: 1024, width: 1180 },
} as const;

/** A name from `viewports`. */
export type ViewportName = keyof typeof viewports;

/** Whether `name` is one of `viewports`. */
export const isViewportName = (name: string): name is ViewportName => Object.hasOwn(viewports, name);

/** The page's URL: `pagePath` on `base` (which may itself have a path), or `pagePath` itself when it is a full URL, for an app with several hosts. */
export function screenshotUrl(base: string, pagePath: string): string {
	if (/^https?:\/\//.test(pagePath)) {
		return pagePath;
	}

	return new URL(pagePath.replace(/^\/+/, ''), base.endsWith('/') ? base : `${base}/`).href;
}

/**
 * A file name for a shot of `pagePath` at `viewport`, from its path:
 * `/dashboard/calendar` at tablet is `dashboard-calendar-tablet.png`.
 */
export function screenshotFileName(pagePath: string, viewport: ViewportName): string {
	const local = /^https?:\/\//.test(pagePath) ? new URL(pagePath).pathname : pagePath;
	const slug = local
		.split(/[?#]/, 1)[0]
		?.toLowerCase()
		.replaceAll(/[^\da-z]+/g, '-')
		.replaceAll(/^-|-$/g, '');
	return `${slug === undefined || slug === '' ? 'home' : slug}-${viewport}.png`;
}
