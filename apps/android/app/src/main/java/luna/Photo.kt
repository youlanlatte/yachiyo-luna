package luna

import android.content.Context
import android.graphics.*
import android.media.ExifInterface
import android.net.Uri
import android.util.Base64
import java.io.ByteArrayOutputStream
import kotlin.math.roundToInt

class Photo(val preview:Bitmap,val jpeg:String){
    companion object{
        fun read(context:Context,uri:Uri):Photo{
            require(uri.scheme=="content")
            val bytes=requireNotNull(context.contentResolver.openInputStream(uri)).use{limitedRead(it,20*1024*1024)}
            val opts=BitmapFactory.Options().apply{inJustDecodeBounds=true;inSampleSize=1}
            BitmapFactory.decodeByteArray(bytes,0,bytes.size,opts)
            require(opts.outWidth in 1..40000 && opts.outHeight in 1..40000)
            val orientation=runCatching{
                ExifInterface(bytes.inputStream()).getAttributeInt(ExifInterface.TAG_ORIENTATION,1)
            }.getOrDefault(1)
            while(maxOf(opts.outWidth,opts.outHeight)/opts.inSampleSize>2560)opts.inSampleSize*=2
            opts.inJustDecodeBounds=false
            val src=requireNotNull(BitmapFactory.decodeByteArray(bytes,0,bytes.size,opts))
            val scale=minOf(1f,1280f/maxOf(src.width,src.height))
            val matrix=Matrix().apply{
                when(orientation){
                    2->setScale(-1f,1f)
                    3->setRotate(180f)
                    4->setScale(1f,-1f)
                    5->{setRotate(90f);postScale(-1f,1f)}
                    6->setRotate(90f)
                    7->{setRotate(-90f);postScale(-1f,1f)}
                    8->setRotate(-90f)
                }
                postScale(scale,scale)
            }
            val rect=RectF(0f,0f,src.width.toFloat(),src.height.toFloat())
            matrix.mapRect(rect)
            matrix.postTranslate(-rect.left,-rect.top)
            val image=Bitmap.createBitmap(rect.width().roundToInt().coerceAtLeast(1),rect.height().roundToInt().coerceAtLeast(1),Bitmap.Config.ARGB_8888)
            Canvas(image).apply{drawColor(Color.WHITE);drawBitmap(src,matrix,Paint(Paint.FILTER_BITMAP_FLAG))}
            src.recycle()
            val out=ByteArrayOutputStream()
            check(image.compress(Bitmap.CompressFormat.JPEG,86,out))
            val ratio=minOf(1f,256f/maxOf(image.width,image.height))
            val thumb=Bitmap.createScaledBitmap(image,maxOf(1,(ratio*image.width).toInt()),maxOf(1,(ratio*image.height).toInt()),true)
            if(thumb!==image)image.recycle()
            return Photo(thumb,Base64.encodeToString(out.toByteArray(),Base64.NO_WRAP))
        }
    }
}
