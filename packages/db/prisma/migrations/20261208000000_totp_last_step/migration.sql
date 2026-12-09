-- Last accepted TOTP time step per user, so a code cannot be used twice.
ALTER TABLE "users" ADD COLUMN "two_factor_last_totp_step" INTEGER;
