-- Stage E: passkeys / security keys (WebAuthn) as an additional second factor for platform
-- accounts. Additive only. Rollback: drop the table and the two PlatformAuthState columns.

-- AlterTable
ALTER TABLE "PlatformAuthState" ADD COLUMN     "webauthn_challenge" TEXT,
ADD COLUMN     "webauthn_challenge_expires_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "WebAuthnCredential" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "credential_id" TEXT NOT NULL,
    "public_key" BYTEA NOT NULL,
    "counter" BIGINT NOT NULL DEFAULT 0,
    "transports" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),

CONSTRAINT "WebAuthnCredential_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WebAuthnCredential_credential_id_key" ON "WebAuthnCredential"("credential_id");

-- CreateIndex
CREATE INDEX "WebAuthnCredential_user_id_idx" ON "WebAuthnCredential"("user_id");

-- AddForeignKey
ALTER TABLE "WebAuthnCredential" ADD CONSTRAINT "WebAuthnCredential_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
