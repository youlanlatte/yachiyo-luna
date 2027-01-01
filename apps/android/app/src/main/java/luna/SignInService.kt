package luna

import android.app.*
import android.content.Intent
import android.os.Handler
import android.os.Looper

/** Keeps the short-lived loopback receiver reachable while the browser owns the screen. */
class SignInService : Service() {
    private val timer=Handler(Looper.getMainLooper())
    override fun onBind(intent:Intent?)=null

    override fun onCreate(){
        super.onCreate()
        val channel="plan-sign-in"
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(channel,"ChatGPT · 登录",NotificationManager.IMPORTANCE_LOW))
        val back=PendingIntent.getActivity(this,0,Intent(this,MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_IMMUTABLE)
        val notice=Notification.Builder(this,channel)
            .setSmallIcon(R.drawable.luna).setContentTitle("Yachiyo Luna · ChatGPT")
            .setContentText("正在连接，点按返回应用 · Return to app")
            .setContentIntent(back).setOngoing(true).setOnlyAlertOnce(true).build()
        startForeground(71,notice)
        timer.postDelayed({stopSelf()},400_000L)
    }
    override fun onStartCommand(intent:Intent?,flags:Int,startId:Int)=START_NOT_STICKY
    override fun onDestroy(){
        timer.removeCallbacksAndMessages(null)
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}
