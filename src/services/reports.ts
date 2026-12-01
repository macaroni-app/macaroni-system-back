import { FilterQuery } from 'mongoose'

// Models
import Invoice from '../models/invoice'
import { afipConfig } from '../config/afipConfig'
import Sale from '../models/sales'
import SaleItem from '../models/saleItems'
import FixedCost from '../models/fixedCosts'
import InventoryTransaction from '../models/inventoryTransactions'

// Types
import { SaleType } from '../schemas/sales'
import { SaleItemType } from '../schemas/saleItems'
import { FixedCostType } from '../schemas/fixedCosts'
import { InventoryTransactionType } from '../schemas/inventoryTransactions'

export const reportService = {
  getMonthlyBilling: async (now = new Date()) => {
    const localMonth = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'America/Argentina/Cordoba', year: 'numeric', month: '2-digit'
    }).format(now)
    const [year, month] = localMonth.split('-').map(Number)
    const months = Array.from({ length: 12 }, (_, index) =>
      new Date(Date.UTC(year, month - 12 + index, 1)).toISOString().slice(0, 7))
    const firstDay = months[0].replace('-', '') + '01'
    const nextMonth = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7).replace('-', '') + '01'

    const rows = await Invoice.aggregate<{ _id: string, total: number, count: number, unmatched: number }>([
      { $match: { cuit: afipConfig.cuit, cbteFch: { $gte: firstDay, $lt: nextMonth } } },
      { $lookup: { from: Sale.collection.name, localField: 'sale', foreignField: '_id',
        as: 'linkedSale', pipeline: [{ $project: { isBilled: 1, isDeleted: 1, status: 1 } }] } },
      { $unwind: { path: '$linkedSale', preserveNullAndEmptyArrays: true } },
      { $set: { billed: { $and: [
        { $eq: ['$linkedSale.isBilled', true] }, { $eq: ['$linkedSale.status', 'PAID'] },
        { $ne: ['$linkedSale.isDeleted', true] }
      ] } } },
      { $group: {
        _id: { $substrBytes: ['$cbteFch', 0, 6] },
        total: { $sum: { $cond: ['$billed', { $toDecimal: '$totalAmount' }, 0] } },
        count: { $sum: { $cond: ['$billed', 1, 0] } },
        unmatched: { $sum: { $cond: ['$billed', 0, 1] } }
      } },
      { $project: { total: { $toDouble: { $round: ['$total', 2] } }, count: 1, unmatched: 1 } }
    ])
    const byMonth = new Map(rows.map(row => [row._id, row]))
    return months.map(month => {
      const row = byMonth.get(month.replace('-', ''))
      return { month, total: row?.total ?? 0, count: row?.count ?? 0, unmatched: row?.unmatched ?? 0 }
    })
  },
  getAllSales: (options: FilterQuery<SaleType>) => {
    try {
      return Sale.find({ ...options })
        .populate('client')
        .populate('paymentMethod')
        .populate('createdBy', ['firstName', 'lastName'])
        .sort({ sortingDate: -1 })
    } catch (error) {
      return error
    }
  },
  getAllSaleItems: (options: FilterQuery<SaleItemType>) => {
    try {
      return SaleItem.find({ ...options }).populate({ path: 'product', populate: { path: 'productType', select: 'name' } }).populate('sale').sort({ createdAt: -1 })
    } catch (error) {
      return error
    }
  },
  getAllFixedCosts: (options: FilterQuery<FixedCostType>) => {
    try {
      return FixedCost.find({ ...options }).sort({ sortingDate: -1 })
    } catch (error) {
      return error
    }
  },
  getAllInventoryTransactions: (options: FilterQuery<InventoryTransactionType>) => {
    try {
      return InventoryTransaction.find({ ...options }).populate('asset').populate('createdBy', ['firstName', 'lastName']).sort({ sortingDate: -1 })
    } catch (error) {
      return error
    }
  }
}
