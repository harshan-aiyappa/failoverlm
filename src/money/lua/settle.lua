-- Settle a hold: release it, and add what the attempt really spent.
--
-- Exercise 4 (S4), with reserve.lua. The spec is test/budget-holds.test.ts.
--
-- KEYS[i]  the same budget hashes the hold was reserved against
-- ARGV[1]  hold id
-- ARGV[2]  hold amount, micro-dollars (as reserved)
-- ARGV[3]  actual spend, micro-dollars
-- ARGV[4]  now, ms since the epoch
--
-- Returns 1 when this call counted, 0 when the hold was already settled (a
-- retried settle must change nothing).
--
-- PLACEHOLDER until the exercise is done: not idempotent. Settling twice
-- releases the hold twice and adds the spend twice.

local amount = tonumber(ARGV[2])
local actual = tonumber(ARGV[3])
for _, key in ipairs(KEYS) do
  redis.call('HINCRBY', key, 'held', -amount)
  redis.call('HINCRBY', key, 'spent', actual)
end
return 1
