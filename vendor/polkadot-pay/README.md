# Polkadot Pay packages

Prototype for test networks only. The tarballs come from
[`paritytech/polkadot-pay-server-community`](https://github.com/paritytech/polkadot-pay-server-community),
`proto/pay-engine` at `b22c24522104a811ef7830508be0c4598dc6a59d` plus the MongoDB
store (`local/mongo-store` at `29fa3d9044f9767d2e93bcd3abad8730f3044a02`). They
are licensed under GPL-3.0-or-later; see `LICENSE`.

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
