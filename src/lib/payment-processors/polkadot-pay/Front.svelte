<script context="module" lang="ts">
	import { tr, type Front } from '../front';
	import type declaration from './declaration';

	export const front: Front<typeof declaration> = {
		settings: {
			fields: {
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
		}
	};
</script>
