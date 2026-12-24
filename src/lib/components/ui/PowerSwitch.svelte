<script lang="ts">
	interface Props {
		checked: boolean;
		statusText: string;
		onchange: () => void;
		label?: string;
		id?: string;
		class?: string;
	}

	let {
		checked,
		statusText,
		onchange,
		label = 'Power',
		id,
		class: className = ''
	}: Props = $props();

	const uid = $props.id();
	const inputId = $derived(id ?? `power-switch-${uid}`);
	const statusId = $derived(`${inputId}-status`);
</script>

<div class="inline-flex items-center gap-2 font-mono text-xs font-semibold uppercase {className}">
	<label for={inputId} class="cursor-pointer select-none">
		{label}
	</label>
	<input
		id={inputId}
		type="checkbox"
		role="switch"
		{...({ switch: '' } as Record<string, string>)}
		class="century-switch"
		{checked}
		aria-describedby={statusId}
		{onchange}
	/>
	<span
		id={statusId}
		class="rounded-sm border px-1.5 py-0.5 text-[10px] tracking-wider {checked
			? 'border-[var(--cr-accent)] bg-[var(--cr-accent)]/15 text-[var(--cr-text)]'
			: 'border-[var(--cr-border)] bg-[var(--cr-panel)] text-[var(--cr-muted)]'}"
	>
		{statusText}
	</span>
</div>
