const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const MinimalBank = await hre.ethers.getContractFactory("MinimalBank");
  const contract = await MinimalBank.deploy();
  await contract.deployed();

  const address = contract.address;
  console.log("MinimalBank deployed to:", address);

  // percorso del file condiviso
  const deploymentPath = path.join(__dirname, "..", "..", "deployment.json");

  const data = {
    network: "localhost",
    contract: "MinimalBank",
    address: address,
    timestamp: new Date().toISOString()
  };

  fs.writeFileSync(deploymentPath, JSON.stringify(data, null, 2));
  console.log("deployment.json updated");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
