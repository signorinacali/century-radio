export function computeCenturyDate(dayOffset = 0, yearOffset = 100, baseDate = new Date()): string {
	const d = new Date(baseDate);
	d.setDate(d.getDate() + dayOffset);
	const targetYear = d.getFullYear() - yearOffset;
	const month = String(d.getMonth() + 1).padStart(2, '0');
	const day = String(d.getDate()).padStart(2, '0');
	return `${targetYear}-${month}-${day}`;
}

export function formatCenturyDateLong(isoDate: string): string {
	const [y, m, d] = isoDate.split('-').map(Number);
	const date = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
	return date.toLocaleDateString('en-US', {
		weekday: 'long',
		month: 'long',
		day: 'numeric',
		year: 'numeric',
		timeZone: 'UTC'
	});
}
