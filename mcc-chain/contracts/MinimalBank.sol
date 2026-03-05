// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract MinimalBank {
    mapping(uint256 => uint256) private balances;

    constructor() {
        balances[1] = 1000;
        balances[2] = 500;
    }

    function get_account_balance(uint256 accountId)
        external
        view
        returns (uint256)
    {
        return balances[accountId];
    }

    function transfer_funds(
        uint256 from,
        uint256 to,
        uint256 amount
    ) external {
        require(balances[from] >= amount, "Insufficient funds");

        unchecked {
            balances[from] -= amount;
            balances[to] += amount;
        }
    }
}
