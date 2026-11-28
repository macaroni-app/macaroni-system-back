import { FilterQuery } from 'mongoose'
import Sale from '../models/sales'
import { SaleType } from '../schemas/sales'

const findSales = (filter: FilterQuery<SaleType>) => Sale.find(filter)
  .populate('client').populate('business').populate('paymentMethod').populate('orderRequest')
  .populate('createdBy', ['firstName', 'lastName']).sort({ sortingDate: -1, _id: -1 })

function periodFilter (start: string, end: string) {
  const until = new Date(end)
  until.setUTCDate(until.getUTCDate() + 1)
  return { isDeleted: false, createdAt: { $gte: new Date(start), $lt: until } }
}

export const salesService = {
  getAll: (options: FilterQuery<SaleType>) => {
    try {
      return findSales(options)
    } catch (error) {
      return error
    }
  },
  page: (start: string, end: string, page: number) =>
    findSales(periodFilter(start, end)).skip((page - 1) * 10).limit(10).lean(),
  summary: async (start: string, end: string, showAmounts: boolean) => {
    const filter = periodFilter(start, end)
    if (!showAmounts) return { total: await Sale.countDocuments(filter) }
    const [summary] = await Sale.aggregate([
      { $match: filter },
      { $group: {
        _id: null,
        total: { $sum: 1 },
        billing: { $sum: { $cond: [{ $eq: ['$status', 'PAID'] }, '$total', 0] } },
        cost: { $sum: { $cond: [{ $eq: ['$status', 'PAID'] }, '$costTotal', 0] } }
      } },
      { $project: { _id: 0, total: 1, billing: 1, cost: 1 } }
    ])
    return summary ?? { total: 0, billing: 0, cost: 0 }
  },
  getOne: (options: FilterQuery<SaleType>) => {
    try {
      return Sale.findOne({ ...options })
    } catch (error) {
      return error
    }
  },
  store: (newSale: SaleType) => {
    try {
      return Sale.create(newSale)
    } catch (error) {
      return error
    }
  },
  delete: (id: string) => {
    try {
      return Sale.deleteOne({ _id: id })
    } catch (error) {
      return error
    }
  },
  update: async (id: string, newSaleData: SaleType) => {
    try {
      const sale = await Sale.findOne({ _id: id }) as SaleType
      sale.client = newSaleData?.client
      sale.paymentMethod = newSaleData?.paymentMethod
      sale.paymentChannel = newSaleData?.paymentChannel
      sale.isRetail = newSaleData?.isRetail
      sale.orderRequest = newSaleData?.orderRequest
      sale.costTotal = newSaleData?.costTotal
      sale.total = newSaleData?.total
      sale.status = newSaleData?.status
      sale.discount = newSaleData?.discount
      sale.isBilled = newSaleData?.isBilled

      return await Sale.updateOne({ _id: id }, { $set: { ...sale } })
    } catch (error) {
      return error
    }
  }

}
