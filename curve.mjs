const schedule =
  process.argv.includes("--local") && process.argv.includes("--scheduler");
import * as d from "@meteora-ag/dynamic-bonding-curve-sdk";
import { checkFeeBps, DEFAULT_FEE_BPS } from "./public/fees.js";
export function parameters(feeBps = DEFAULT_FEE_BPS, scheduler = false) {
  return {
    token: {
      tokenType: d.TokenType.SPLToken,
      tokenBaseDecimal: 6,
      tokenQuoteDecimal: 9,
      tokenAuthorityOption: d.TokenAuthorityOption.Immutable,
      totalTokenSupply: 1e9,
      leftover: 0,
    },
    fee: {
      baseFeeParams: {
        baseFeeMode: 0,
        feeSchedulerParam: {
          startingFeeBps: scheduler ? 9000 : feeBps,
          endingFeeBps: feeBps,
          numberOfPeriod: scheduler ? 100 : 0,
          totalDuration: scheduler ? 300 : 0,
        },
      },
      dynamicFeeEnabled: false,
      collectFeeMode: 0,
      creatorTradingFeePercentage: 0,
      poolCreationFee: 0,
      enableFirstSwapWithMinFee: false,
    },
    migration: {
      migrationOption: d.MigrationOption.MET_DAMM_V2,
      migrationFeeOption: d.MigrationFeeOption.Customizable,
      migrationFee: { feePercentage: 0, creatorFeePercentage: 0 },
      migratedPoolFee: {
        collectFeeMode: d.MigratedCollectFeeMode.QuoteToken,
        dynamicFee: 0,
        poolFeeBps: 100,
        baseFeeMode: 0,
      },
    },
    liquidityDistribution: {
      partnerLiquidityPercentage: 0,
      partnerPermanentLockedLiquidityPercentage: 100,
      creatorLiquidityPercentage: 0,
      creatorPermanentLockedLiquidityPercentage: 0,
    },
    lockedVesting: {
      totalLockedVestingAmount: 0,
      numberOfVestingPeriod: 0,
      cliffUnlockAmount: 0,
      totalVestingDuration: 0,
      cliffDurationFromMigrationTime: 0,
    },
    activationType: d.ActivationType.Timestamp,
    percentageSupplyOnMigration: 20,
    migrationQuoteThreshold: 0.002,
  };
}
export function sandboxCurve(feeBps = DEFAULT_FEE_BPS) {
  return d.buildCurve(
    parameters(schedule ? 100 : checkFeeBps(feeBps), schedule),
  );
}
