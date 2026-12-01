import { afterEach, expect, it, vi } from 'vitest'
import Invoice from '../../models/invoice'
import { reportService } from '../reports'

afterEach(() => { vi.restoreAllMocks() })

it('uses the local issuance month across New Year and retains empty and unreconciled months', async () => {
  const aggregate = vi.spyOn(Invoice, 'aggregate').mockResolvedValue([
    { _id: '202612', count: 2, total: 1234.56, unmatched: 1 }
  ])
  const months = await reportService.getMonthlyBilling(new Date('2027-01-01T01:30:00Z'))
  expect(aggregate).toHaveBeenCalledTimes(1)
  expect(aggregate.mock.calls[0][0]?.[0]).toMatchObject({
    $match: { cbteFch: { $gte: '20260101', $lt: '20270101' } }
  })
  expect(months).toHaveLength(12)
  expect(months[0]).toEqual({ month: '2026-01', total: 0, count: 0, unmatched: 0 })
  expect(months[11]).toEqual({ month: '2026-12', total: 1234.56, count: 2, unmatched: 1 })
})
