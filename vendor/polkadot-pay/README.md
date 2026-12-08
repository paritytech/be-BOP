# Polkadot Pay packages

Prototype for test networks only. The tarballs come from
[`paritytech/polkadot-pay-server-community`](https://github.com/paritytech/polkadot-pay-server-community),
`main` at `3a5da80c43c3369a79d9f4ee17e746c22e14a0c8`, with the MongoDB
store on `local/mongo-store` at `7fdf19116d6fd41c0aff1b40f84bed2ca67d6948`
(store commit `d6c424c350a879c78fbaf4ed681cb3c783a2fafa`). They are licensed
under GPL-3.0-or-later; see `LICENSE`.

To regenerate, use Bun 1.4.5. Set `vendor` to the absolute path of this directory,
then run the following from `modules/` in the source checkout at that commit:

```sh
bun install --frozen-lockfile
for name in polkadot-pay polkadot-pay-engine polkadot-pay-store-mongodb; do
  (
    cd "$name" &&
      bun run build &&
      version=$(bun -p 'require("./package.json").version') &&
      bun pm pack --ignore-scripts --destination "$vendor" &&
      mv "$vendor/parity-$name-$version.tgz" "$vendor/$name.tgz"
  ) || exit 1
done
```

Bun replaces `workspace:*` with the local package version when it packs. be-BOP's
pnpm overrides resolve those internal dependencies to the corresponding checked-in
tarballs instead of a registry. After repacking, run `pnpm install --force --no-frozen-lockfile`
from be-BOP and commit the refreshed `pnpm-lock.yaml` with the tarballs.

## Running Built-in payments

Run exactly one be-BOP process per database in Built-in mode; do not route
checkout or run order jobs on other replicas. Only the process holding be-BOP's
payment worker lock can take Built-in payments. The engine has no remote create
or topic-adoption API. Use Payment server mode for replicated be-BOP.

Set `POLKADOT_PAY_MASTER_KEY` to a persistent 32-byte key encoded as 64 hex
characters. Keep it with your database backups: changing or losing it prevents
the engine from recovering pending payments. In the Polkadot Pay admin settings,
choose **Built-in**, select **Paseo Next V2**, and enter the test operator
recovery phrase. Let pending payments finish before changing mode or operator;
retain the key and database across restarts. Allow up to 90 seconds for graceful
worker shutdown when configuring the process supervisor.

A payment is not marked paid while it is confirming. The engine resumes it
after restart and be-BOP marks the order paid once settlement is final.
