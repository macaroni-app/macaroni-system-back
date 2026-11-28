import { model, Schema, Document, SchemaTypes } from 'mongoose'

interface ISaleItemVariantSelection {
  productItem: string
  assetVariant: string
  quantity: number
}
export interface ISaleItem extends Document {
  sale: string
  product: string
  quantity: number
  subtotal: number
  variantSelections?: ISaleItemVariantSelection[]
  isDeleted: boolean
  createdAt: Date
  updatedAt: Date
  deletedAt: Date
  createdBy: string
  updatedBy: string
}

const saleItemSchema = new Schema({
  sale: {
    type: SchemaTypes.ObjectId,
    ref: 'sale',
    required: true
  },
  product: {
    type: SchemaTypes.ObjectId,
    ref: 'product'
  },
  quantity: {
    type: Number,
    required: true
  },
  subtotal: {
    type: Number,
    required: true
  },
  variantSelections: {
    type: [{
      productItem: {
        type: SchemaTypes.ObjectId,
        ref: 'productItem',
        required: true
      },
      assetVariant: {
        type: SchemaTypes.ObjectId,
        ref: 'assetVariant',
        required: true
      },
      quantity: {
        type: Number,
        required: true
      }
    }],
    default: []
  },
  createdAt: {
    type: Date,
    inmutable: true,
    default: () => {
      const now = new Date().toLocaleString('es-MX', {
        timeZone: 'America/Argentina/Buenos_Aires'
      })
      const dateWithoutTime = now.split(',')[0]

      const day = dateWithoutTime.split('/')[0]
      const month = dateWithoutTime.split('/')[1]
      const year = dateWithoutTime.split('/')[2]

      const dateToSave = new Date(`${month}/${day}/${year}`)
      dateToSave.setHours(12, 0, 0, 0)

      return dateToSave
    }
  },
  updatedAt: {
    type: Date,
    default: () => {
      const now = new Date().toLocaleString('es-MX', {
        timeZone: 'America/Argentina/Buenos_Aires'
      })
      const dateWithoutTime = now.split(',')[0]

      const day = dateWithoutTime.split('/')[0]
      const month = dateWithoutTime.split('/')[1]
      const year = dateWithoutTime.split('/')[2]

      const dateToSave = new Date(`${month}/${day}/${year}`)

      dateToSave.setHours(12, 0, 0, 0)

      return dateToSave
    }
  },
  deletedAt: {
    type: Date
  },
  isDeleted: {
    type: Boolean,
    default: false
  },
  createdBy: {
    type: SchemaTypes.ObjectId,
    ref: 'user',
    required: true
  },
  updatedBy: {
    type: SchemaTypes.ObjectId,
    ref: 'user',
    required: true
  }
})

saleItemSchema.index({ sale: 1 })

const SaleItem = model<ISaleItem>('saleItems', saleItemSchema)

export default SaleItem
