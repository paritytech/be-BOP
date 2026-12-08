<script context="module" lang="ts">
	import { tr, type Front, type SettingsTexts } from '../front';
	import declaration, { BUILT_IN_NETWORK } from './declaration';

	export const front: Front<typeof declaration> = { settings: 'custom' };

	const { operatorMnemonic, backendUrl, backendApiKey } = declaration.config.fields;
	const builtInFields = { operatorMnemonic };
	const serverFields = { backendUrl, backendApiKey };
	const settings: SettingsTexts = {
		fields: {
			operatorMnemonic: {
				label: tr('admin.polkadotPay.operatorMnemonic', {
					en: 'Operator recovery phrase',
					fr: 'Phrase de récupération de l’opérateur',
					de: 'Wiederherstellungsphrase des Betreibers',
					'es-sv': 'Frase de recuperación del operador',
					it: 'Frase di recupero dell’operatore',
					nl: 'Herstelzin van de beheerder',
					pt: 'Frase de recuperação do operador'
				})
			},
			backendUrl: {
				label: tr('admin.polkadotPay.backendUrl', {
					en: 'Payment server URL',
					fr: 'URL du serveur de paiement',
					de: 'URL des Zahlungsservers',
					'es-sv': 'URL del servidor de pagos',
					it: 'URL del server di pagamento',
					nl: 'URL van de betaalserver',
					pt: 'URL do servidor de pagamentos'
				})
			},
			backendApiKey: {
				label: tr('admin.polkadotPay.backendApiKey', {
					en: 'Payment server key',
					fr: 'Clé du serveur de paiement',
					de: 'Schlüssel des Zahlungsservers',
					'es-sv': 'Clave del servidor de pagos',
					it: 'Chiave del server di pagamento',
					nl: 'Sleutel van de betaalserver',
					pt: 'Chave do servidor de pagamentos'
				})
			}
		}
	};

	const modeLabel = tr('admin.polkadotPay.mode', {
		en: 'Payment mode',
		fr: 'Mode de paiement',
		de: 'Zahlungsmodus',
		'es-sv': 'Modo de pago',
		it: 'Modalità di pagamento',
		nl: 'Betaalmodus',
		pt: 'Modo de pagamento'
	});
	const selectMode = tr('admin.polkadotPay.selectMode', {
		en: 'Choose a mode',
		fr: 'Choisir un mode',
		de: 'Modus auswählen',
		'es-sv': 'Elige un modo',
		it: 'Scegli una modalità',
		nl: 'Kies een modus',
		pt: 'Escolha um modo'
	});
	const builtIn = tr('admin.polkadotPay.builtIn', {
		en: 'Built-in',
		fr: 'Intégré',
		de: 'Integriert',
		'es-sv': 'Integrado',
		it: 'Integrato',
		nl: 'Ingebouwd',
		pt: 'Integrado'
	});
	const paymentServer = tr('admin.polkadotPay.paymentServer', {
		en: 'Payment server',
		fr: 'Serveur de paiement',
		de: 'Zahlungsserver',
		'es-sv': 'Servidor de pagos',
		it: 'Server di pagamento',
		nl: 'Betaalserver',
		pt: 'Servidor de pagamentos'
	});
	const networkLabel = tr('admin.polkadotPay.network', {
		en: 'Payment network',
		fr: 'Réseau de paiement',
		de: 'Zahlungsnetzwerk',
		'es-sv': 'Red de pagos',
		it: 'Rete di pagamento',
		nl: 'Betaalnetwerk',
		pt: 'Rede de pagamentos'
	});
</script>

<script lang="ts">
	import { useI18n } from '$lib/i18n';
	import ConfigForm from '../ConfigForm.svelte';

	export let config: Record<string, unknown>;

	const { tInline } = useI18n();
	let mode: string;
	$: mode = String(config.mode || (config.backendUrl ? 'payment-server' : ''));
</script>

<label class="form-label">
	{tInline(modeLabel)}
	<select class="form-input" name="mode" bind:value={mode} required>
		<option value="" disabled>{tInline(selectMode)}</option>
		<option value="built-in">{tInline(builtIn)}</option>
		<option value="payment-server">{tInline(paymentServer)}</option>
	</select>
</label>
{#if mode === 'built-in'}
	<label class="form-label">
		{tInline(networkLabel)}
		<select class="form-input" name="network" required>
			<option value={BUILT_IN_NETWORK}>Paseo Next V2</option>
		</select>
	</label>
	<ConfigForm fields={builtInFields} {settings} {config} />
{:else if mode === 'payment-server'}
	<ConfigForm fields={serverFields} {settings} {config} />
{/if}
