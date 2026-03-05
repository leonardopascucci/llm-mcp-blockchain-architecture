const hre = require("hardhat");

async function main() {
  const address = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
  const c = await hre.ethers.getContractAt("MinimalBank", address);

  const b1 = await c.get_account_balance(1);
  const b2 = await c.get_account_balance(2);

  console.log("Balance(1):", b1.toString());
  console.log("Balance(2):", b2.toString());

  console.log("Transferring 200 from 1 to 2...");
  const tx = await c.transfer_funds(1, 2, 200);
  await tx.wait();

  const b1a = await c.get_account_balance(1);
  const b2a = await c.get_account_balance(2);

  console.log("After transfer:");
  console.log("Balance(1):", b1a.toString());
  console.log("Balance(2):", b2a.toString());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
